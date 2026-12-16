-- Amounts are for the existing one-hour slot, represented in euro cents.
-- A NULL amount preserves appointments and availability created before pricing was introduced.
alter table public.availability add column price_cents integer check (price_cents >= 0);
alter table public.appointments add column price_cents integer check (price_cents >= 0);

drop function public.available_slots(text,uuid);
create function public.available_slots(p_language text, p_buddy uuid default null)
returns table (id uuid, starts_at timestamptz, ends_at timestamptz, buddy_name text, reference_count integer, price_cents integer)
language sql stable security definer set search_path = ''
as $$
  with viewer as (
    select exists(select from auth.users where id = auth.uid() and email_confirmed_at is not null) as verified
  )
  select s.id, s.starts_at, s.ends_at, b.display_name, case when viewer.verified then refs.count else 0 end, s.price_cents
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

drop function public.add_availability(date,time);
create function public.add_availability(p_date date, p_time time, p_price_cents integer default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  local_time timestamp := p_date + p_time;
  start_at timestamptz := local_time at time zone 'Europe/Madrid';
  slot uuid;
begin
  if not exists (select from public.buddies where id = actor and active and public.verified_reference_count(actor) >= 2) then raise exception 'auth_required'; end if;
  if start_at is null or start_at <= now() or start_at > now() + interval '61 days'
      or (start_at at time zone 'Europe/Madrid') <> local_time then raise exception 'invalid_date'; end if;
  insert into public.availability(buddy, starts_at, ends_at, price_cents)
    values (actor, start_at, start_at + interval '1 hour', p_price_cents) returning id into slot;
  return slot;
exception when exclusion_violation then raise exception 'slot_unavailable';
end;
$$;

drop function public.request_appointment(uuid,uuid,text,text,text,text);
create function public.request_appointment(p_id uuid, p_slot uuid, p_category text, p_language text, p_details text, p_locale text, p_price_cents integer default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  s public.availability%rowtype;
begin
  if actor is null then raise exception 'auth_required'; end if;
  if exists (select from public.appointments a where a.id = p_id and a.requester = actor) then return p_id; end if;
  select * into s from public.availability where id = p_slot for update;
  if exists (select from public.appointments a where a.id = p_id and a.requester = actor) then return p_id; end if;
  if s.id is null or not s.is_open or s.starts_at <= clock_timestamp()
    or s.buddy = actor or not exists (
      select from public.buddies b where b.id = s.buddy and b.active and public.verified_reference_count(b.id) >= 2
        and p_language = any(b.languages)
    ) then raise exception 'slot_unavailable'; end if;
  if s.price_cents is distinct from p_price_cents then raise exception 'price_changed'; end if;
  if p_details is null or char_length(btrim(p_details)) not between 12 and 1500 then raise exception 'invalid_details'; end if;
  insert into public.appointments(id, slot_id, buddy, requester, starts_at, ends_at, category, language, details, locale, price_cents)
    values (p_id, s.id, s.buddy, actor, s.starts_at, s.ends_at, p_category, p_language, btrim(p_details), p_locale, s.price_cents);
  return p_id;
exception when unique_violation or exclusion_violation then
  if exists (select from public.appointments a where a.id = p_id and a.requester = actor) then return p_id; end if;
  raise exception 'slot_unavailable';
end;
$$;

create or replace function public.appointment_dashboard()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := auth.uid();
begin
  if actor is null then raise exception 'auth_required'; end if;
  return jsonb_build_object(
    'is_buddy', exists(select from public.buddies b where b.id = actor and b.active and public.verified_reference_count(b.id) >= 2),
    'requested', coalesce((
      select jsonb_agg(to_jsonb(a) - 'requester' - 'buddy' || jsonb_build_object('buddy_name', b.display_name)
        order by a.starts_at desc)
      from public.appointments a join public.buddies b on b.id = a.buddy where a.requester = actor
    ), '[]'::jsonb),
    'incoming', coalesce((
      select jsonb_agg(to_jsonb(a) - 'requester' - 'buddy' order by a.starts_at desc)
      from public.appointments a where a.buddy = actor
        and exists (select from public.buddies b where b.id = actor and b.active and public.verified_reference_count(b.id) >= 2)
    ), '[]'::jsonb),
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
        'status', coalesce(a.status, 'available'), 'price_cents', s.price_cents) order by s.starts_at)
      from public.availability s left join public.appointments a
        on a.slot_id = s.id and a.status in ('pending','confirmed','completed')
      where s.buddy = actor and s.is_open and s.starts_at > now()
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.available_slots(text,uuid), public.add_availability(date,time,integer),
  public.request_appointment(uuid,uuid,text,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.available_slots(text,uuid) to anon, authenticated;
grant execute on function public.add_availability(date,time,integer),
  public.request_appointment(uuid,uuid,text,text,text,text,integer) to authenticated;
