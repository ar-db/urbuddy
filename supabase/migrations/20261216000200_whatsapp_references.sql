create table public.whatsapp_references (
  id uuid primary key default gen_random_uuid(),
  buddy uuid not null references public.buddies(id) on delete cascade,
  handle text not null check (handle ~ '^[a-z0-9._]{3,30}$' and handle ~ '[a-z]'),
  token_hash bytea unique,
  expires_at timestamptz,
  verified_at timestamptz,
  revoked_at timestamptz,
  share_handle boolean not null default false,
  unique (buddy, handle)
);
alter table public.whatsapp_references enable row level security;
revoke all on public.whatsapp_references from public, anon, authenticated;

create or replace function public.verified_reference_count(p_buddy uuid)
returns integer language sql stable security definer set search_path = ''
as $$
  select case when exists(select from public.whatsapp_references where buddy = p_buddy) then
    (select count(*)::integer from public.whatsapp_references
      where buddy = p_buddy and verified_at <= now() and revoked_at is null)
  else
    (select count(*)::integer from public.buddy_references r join auth.users u on u.id = r.buddy
      where r.buddy = p_buddy and r.verified_at <= now() and r.revoked_at is null
        and r.referee_email <> lower(btrim(u.email)))
  end;
$$;

create function public.apply_as_buddy(p_name text, p_languages text[], p_locale text, p_first text, p_second text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  first_handle text := lower(ltrim(btrim(p_first), '@'));
  second_handle text := lower(ltrim(btrim(p_second), '@'));
begin
  if actor is null then raise exception 'auth_required'; end if;
  if coalesce(char_length(btrim(p_name)), 0) not between 1 and 80
    or p_languages is null or cardinality(p_languages) = 0 or array_position(p_languages, null) is not null
    or not (p_languages <@ array['en','es','fr','de','ar','hi','it','pt','uk'])
    or first_handle is null or second_handle is null or first_handle = second_handle
    or first_handle !~ '^[a-z0-9._]{3,30}$' or second_handle !~ '^[a-z0-9._]{3,30}$'
    or first_handle !~ '[a-z]' or second_handle !~ '[a-z]'
  then raise exception 'invalid_application'; end if;
  insert into public.buddies(id, display_name, languages, locale)
    values (actor,btrim(p_name),p_languages,p_locale);
  insert into public.whatsapp_references(buddy, handle) values (actor,first_handle),(actor,second_handle);
exception when unique_violation then raise exception 'already_applied';
end;
$$;

create function public.buddy_application_status()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('active', b.active, 'verified', public.verified_reference_count(b.id))
  from public.buddies b where b.id = auth.uid();
$$;

-- Run by an UrBuddy operator. Only a hash is retained in the database.
create function public.issue_whatsapp_reference_link(p_reference uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare code uuid := gen_random_uuid();
begin
  update public.whatsapp_references
    set token_hash = sha256(convert_to(code::text,'UTF8')), expires_at = now() + interval '7 days'
    where id = p_reference and verified_at is null and revoked_at is null;
  if not found then raise exception 'reference_unavailable'; end if;
  return code;
end;
$$;

create function public.validate_whatsapp_reference(p_code uuid, p_share boolean)
returns boolean language sql security definer set search_path = ''
as $$
  with reviewed as (
    update public.whatsapp_references
      set verified_at = now(), share_handle = coalesce(p_share,false), token_hash = null, expires_at = null
      where token_hash = sha256(convert_to(p_code::text,'UTF8'))
        and expires_at > now() and verified_at is null and revoked_at is null
      returning id
  )
  select exists (select from reviewed);
$$;

create function public.buddy_directory()
returns table (id uuid, display_name text, languages text[], reference_count integer, public_handles text[])
language sql stable security definer set search_path = ''
as $$
  select b.id, b.display_name, b.languages, refs.count,
    array(select r.handle from public.whatsapp_references r
      where r.buddy = b.id and r.verified_at <= now() and r.revoked_at is null and r.share_handle
      order by r.handle)
  from public.buddies b
  cross join lateral (select public.verified_reference_count(b.id) as count) refs
  where b.active and refs.count >= 2
  order by b.display_name, b.id;
$$;

drop function public.available_slots(text);
create function public.available_slots(p_language text, p_buddy uuid default null)
returns table (id uuid, starts_at timestamptz, ends_at timestamptz, buddy_name text, reference_count integer)
language sql stable security definer set search_path = ''
as $$
  select s.id, s.starts_at, s.ends_at, b.display_name, refs.count
  from public.availability s join public.buddies b on b.id = s.buddy
  cross join lateral (select public.verified_reference_count(b.id) as count) refs
  where s.is_open and b.active and refs.count >= 2 and p_language = any(b.languages)
    and (p_buddy is null or b.id = p_buddy)
    and s.starts_at > now() and s.starts_at <= now() + interval '61 days'
    and b.id is distinct from auth.uid()
    and not exists (select from public.appointments a where a.slot_id = s.id
                    and a.status in ('pending','confirmed','completed'))
  order by s.starts_at, s.id limit 100;
$$;

revoke execute on function public.apply_as_buddy(text,text[],text,text,text), public.buddy_application_status(),
  public.issue_whatsapp_reference_link(uuid), public.validate_whatsapp_reference(uuid,boolean),
  public.buddy_directory(), public.available_slots(text,uuid) from public, anon, authenticated;
grant execute on function public.apply_as_buddy(text,text[],text,text,text), public.buddy_application_status() to authenticated;
grant execute on function public.validate_whatsapp_reference(uuid,boolean), public.buddy_directory(),
  public.available_slots(text,uuid) to anon, authenticated;
