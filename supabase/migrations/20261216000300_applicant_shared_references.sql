alter table public.whatsapp_references
  add column verified_by uuid references auth.users(id) on delete set null,
  add constraint distinct_referee_accounts unique (buddy, verified_by);

create or replace function public.verified_reference_count(p_buddy uuid)
returns integer language sql stable security definer set search_path = ''
as $$
  select case when exists(select from public.whatsapp_references where buddy = p_buddy) then
    (select count(*)::integer from public.whatsapp_references
      where buddy = p_buddy and verified_by is not null and verified_at <= now() and revoked_at is null)
  else
    (select count(*)::integer from public.buddy_references r join auth.users u on u.id = r.buddy
      where r.buddy = p_buddy and r.verified_at <= now() and r.revoked_at is null
        and r.referee_email <> lower(btrim(u.email)))
  end;
$$;

create function public.buddy_reference_status()
returns table (id uuid, handle text, confirmed boolean)
language sql stable security definer set search_path = ''
as $$
  select r.id, r.handle, r.verified_by is not null and r.revoked_at is null
  from public.whatsapp_references r where r.buddy = auth.uid() order by r.handle;
$$;

create function public.share_buddy_reference(p_reference uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare code uuid := gen_random_uuid();
begin
  update public.whatsapp_references
    set token_hash = sha256(convert_to(code::text,'UTF8')), expires_at = now() + interval '7 days'
    where id = p_reference and buddy = auth.uid() and verified_by is null and revoked_at is null;
  if not found then raise exception 'reference_unavailable'; end if;
  return code;
end;
$$;

create function public.buddy_reference_subject(p_code uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select b.display_name from public.whatsapp_references r
  join public.buddies b on b.id = r.buddy
  where r.token_hash = sha256(convert_to(p_code::text,'UTF8'))
    and r.expires_at > now() and r.verified_by is null and r.revoked_at is null
    and r.buddy <> auth.uid()
    and exists (select from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null);
$$;

drop function public.validate_whatsapp_reference(uuid,boolean);
create function public.validate_whatsapp_reference(p_code uuid, p_attest boolean, p_share boolean)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare actor uuid := auth.uid();
begin
  if p_attest is distinct from true or p_share is distinct from true or not exists (
    select from auth.users where id = actor and email_confirmed_at is not null
  ) then return false; end if;
  update public.whatsapp_references
    set verified_at = now(), verified_by = actor, share_handle = true, token_hash = null, expires_at = null
    where token_hash = sha256(convert_to(p_code::text,'UTF8'))
      and expires_at > now() and verified_by is null and revoked_at is null
      and buddy <> actor;
  return found;
exception when unique_violation then return false;
end;
$$;

create or replace function public.buddy_directory()
returns table (id uuid, display_name text, languages text[], reference_count integer, public_handles text[])
language sql stable security definer set search_path = ''
as $$
  with viewer as (
    select exists(select from auth.users where id = auth.uid() and email_confirmed_at is not null) as verified
  )
  select b.id, b.display_name, b.languages,
    case when viewer.verified then refs.count else 0 end,
    case when viewer.verified then array(
      select r.handle from public.whatsapp_references r
      where r.buddy = b.id and r.verified_by is not null and r.verified_at <= now()
        and r.revoked_at is null and r.share_handle
      order by r.handle
    ) else array[]::text[] end
  from public.buddies b cross join viewer
  cross join lateral (select public.verified_reference_count(b.id) as count) refs
  where b.active and refs.count >= 2
  order by b.display_name, b.id;
$$;

create or replace function public.available_slots(p_language text, p_buddy uuid default null)
returns table (id uuid, starts_at timestamptz, ends_at timestamptz, buddy_name text, reference_count integer)
language sql stable security definer set search_path = ''
as $$
  with viewer as (
    select exists(select from auth.users where id = auth.uid() and email_confirmed_at is not null) as verified
  )
  select s.id, s.starts_at, s.ends_at, b.display_name, case when viewer.verified then refs.count else 0 end
  from public.availability s join public.buddies b on b.id = s.buddy cross join viewer
  cross join lateral (select public.verified_reference_count(b.id) as count) refs
  where s.is_open and b.active and refs.count >= 2 and p_language = any(b.languages)
    and (p_buddy is null or b.id = p_buddy)
    and s.starts_at > now() and s.starts_at <= now() + interval '61 days'
    and b.id is distinct from auth.uid()
    and not exists (select from public.appointments a where a.slot_id = s.id
                    and a.status in ('pending','confirmed','completed'))
  order by s.starts_at, s.id limit 100;
$$;

revoke execute on function public.buddy_reference_status(), public.share_buddy_reference(uuid),
  public.buddy_reference_subject(uuid), public.validate_whatsapp_reference(uuid,boolean,boolean) from public, anon, authenticated;
grant execute on function public.buddy_reference_status(), public.share_buddy_reference(uuid),
  public.buddy_reference_subject(uuid), public.validate_whatsapp_reference(uuid,boolean,boolean) to authenticated;
