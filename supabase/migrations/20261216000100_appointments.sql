create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;
set search_path = public, extensions;

create table public.buddies (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  languages text[] not null check (cardinality(languages) > 0),
  locale text not null default 'en' check (locale in ('en','es')),
  active boolean not null default false
);
create table public.availability (
  id uuid primary key default gen_random_uuid(),
  buddy uuid not null references public.buddies on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at = starts_at + interval '1 hour'),
  is_open boolean not null default true,
  exclude using gist (buddy with =, tstzrange(starts_at, ends_at, '[)') with &&) where (is_open)
);
create table public.appointments (
  id uuid primary key,
  slot_id uuid not null references public.availability on delete cascade,
  buddy uuid not null references public.buddies on delete cascade,
  requester uuid not null references auth.users on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  category text not null check (category in ('paperwork','language','settling','everyday','other')),
  language text not null,
  locale text not null check (locale in ('en','es')),
  details text not null check (char_length(details) between 12 and 1500),
  meeting text check (char_length(meeting) between 1 and 500),
  status text not null default 'pending' check (status in ('pending','confirmed','declined','cancelled','completed')),
  rating integer check (rating between 1 and 5),
  comment text check (char_length(comment) <= 1500),
  created_at timestamptz not null default now(),
  exclude using gist (requester with =, tstzrange(starts_at, ends_at, '[)') with &&)
    where (status in ('pending','confirmed'))
);
create unique index appointments_occupied_slot on public.appointments(slot_id)
  where status in ('pending','confirmed','completed');
create index appointments_requester on public.appointments(requester);
create index appointments_buddy on public.appointments(buddy);
create index availability_start on public.availability(starts_at) where is_open;

create table public.appointment_mail (
  id uuid primary key default gen_random_uuid(),
  appointment uuid not null references public.appointments on delete cascade,
  kind text not null,
  recipient text not null,
  locale text not null,
  starts_at timestamptz not null,
  buddy_name text not null,
  created_at timestamptz not null default now(),
  available_at timestamptz not null default now(),
  first_attempt_at timestamptz,
  attempts integer not null default 0,
  sent_at timestamptz,
  last_error text,
  unique (appointment, kind)
);
create index appointment_mail_due on public.appointment_mail(available_at) where sent_at is null;

alter table public.buddies enable row level security;
alter table public.availability enable row level security;
alter table public.appointments enable row level security;
alter table public.appointment_mail enable row level security;
revoke all on public.buddies, public.availability, public.appointments, public.appointment_mail from public, anon, authenticated;

create table public.buddy_references (
  id uuid primary key default gen_random_uuid(),
  buddy uuid not null references public.buddies on delete cascade,
  referee_name text not null check (char_length(btrim(referee_name)) between 1 and 120),
  referee_email text not null check (referee_email = lower(btrim(referee_email)) and position('@' in referee_email) > 1),
  verified_at timestamptz,
  revoked_at timestamptz,
  unique (buddy, referee_email)
);
alter table public.buddy_references enable row level security;
revoke all on public.buddy_references from public, anon, authenticated;

create function public.verified_reference_count(p_buddy uuid)
returns integer language sql stable security definer set search_path = ''
as $$
  select count(*)::integer
  from public.buddy_references r join auth.users u on u.id = r.buddy
  where r.buddy = p_buddy and r.verified_at <= now() and r.revoked_at is null
    and r.referee_email <> lower(btrim(u.email));
$$;
revoke execute on function public.verified_reference_count(uuid) from public, anon, authenticated;

create function public.available_slots(p_language text)
returns table (id uuid, starts_at timestamptz, ends_at timestamptz, buddy_name text, reference_count integer)
language sql stable security definer set search_path = ''
as $$
  select s.id, s.starts_at, s.ends_at, b.display_name, refs.count
  from public.availability s join public.buddies b on b.id = s.buddy
  cross join lateral (select public.verified_reference_count(b.id) as count) refs
  where s.is_open and b.active and refs.count >= 2 and p_language = any(b.languages)
    and s.starts_at > now() and s.starts_at <= now() + interval '61 days'
    and b.id is distinct from auth.uid()
    and not exists (select from public.appointments a where a.slot_id = s.id
                    and a.status in ('pending','confirmed','completed'))
  order by s.starts_at, s.id limit 100;
$$;

create function public.request_appointment(p_id uuid, p_slot uuid, p_category text, p_language text, p_details text, p_locale text)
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
  if p_details is null or char_length(btrim(p_details)) not between 12 and 1500 then raise exception 'invalid_details'; end if;
  insert into public.appointments(id, slot_id, buddy, requester, starts_at, ends_at, category, language, details, locale)
    values (p_id, s.id, s.buddy, actor, s.starts_at, s.ends_at, p_category, p_language, btrim(p_details), p_locale);
  return p_id;
exception when unique_violation or exclusion_violation then
  if exists (select from public.appointments a where a.id = p_id and a.requester = actor) then return p_id; end if;
  raise exception 'slot_unavailable';
end;
$$;

create function public.appointment_dashboard()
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
        'status', coalesce(a.status, 'available')) order by s.starts_at)
      from public.availability s left join public.appointments a
        on a.slot_id = s.id and a.status in ('pending','confirmed','completed')
      where s.buddy = actor and s.is_open and s.starts_at > now()
    ), '[]'::jsonb)
  );
end;
$$;

create function public.change_appointment(p_id uuid, p_action text, p_meeting text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  a public.appointments%rowtype;
  destination text;
begin
  if actor is null then raise exception 'auth_required'; end if;
  select * into a from public.appointments
    where id = p_id and actor in (requester, buddy) for update;
  if not found then raise exception 'invalid_transition'; end if;
  destination := case p_action when 'confirm' then 'confirmed' when 'decline' then 'declined'
    when 'cancel' then 'cancelled' when 'complete' then 'completed' end;
  if p_action = 'cancel' and a.starts_at > clock_timestamp() and a.status in ('pending','confirmed') then
    null;
  elsif actor = a.buddy and exists (
      select from public.buddies b where b.id = actor and b.active and public.verified_reference_count(b.id) >= 2
    ) and p_action in ('confirm','decline')
      and a.status = 'pending' and a.starts_at > clock_timestamp() then
    if p_action = 'confirm' and coalesce(char_length(btrim(p_meeting)),0) not between 1 and 500 then
      raise exception 'invalid_details';
    end if;
  elsif actor = a.buddy and p_action = 'complete' and a.status = 'confirmed' and a.ends_at <= clock_timestamp() then
    null;
  else
    raise exception 'invalid_transition';
  end if;
  update public.appointments set status = destination,
    meeting = case when p_action = 'confirm' then btrim(p_meeting) else meeting end where id = p_id;
end;
$$;

create function public.review_appointment(p_id uuid, p_rating integer, p_comment text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_rating is null or p_rating not between 1 and 5 or coalesce(char_length(p_comment),0) > 1500 then
    raise exception 'invalid_details';
  end if;
  update public.appointments set rating = p_rating, comment = nullif(btrim(p_comment),'')
    where id = p_id and requester = auth.uid() and status = 'completed' and rating is null;
  if not found then raise exception 'invalid_transition'; end if;
end;
$$;

create function public.add_availability(p_date date, p_time time)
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
  insert into public.availability(buddy, starts_at, ends_at)
    values (actor, start_at, start_at + interval '1 hour') returning id into slot;
  return slot;
exception when exclusion_violation then raise exception 'slot_unavailable';
end;
$$;

create function public.remove_availability(p_slot uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.availability where id = p_slot and buddy = auth.uid() and is_open for update;
  if not found or exists (select from public.appointments where slot_id = p_slot and status in ('pending','confirmed','completed'))
    then raise exception 'slot_unavailable'; end if;
  update public.availability set is_open = false where id = p_slot;
end;
$$;

create function public.queue_appointment_mail()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.status = new.status then return new; end if;
  end if;
  insert into public.appointment_mail(appointment, kind, recipient, locale, starts_at, buddy_name)
    select new.id, new.status, u.email, case when u.id = b.id then b.locale else new.locale end,
      new.starts_at, b.display_name
    from public.buddies b join auth.users u on u.id = case when new.status = 'pending' then new.buddy else new.requester end
    where b.id = new.buddy and u.email is not null;
  if new.status = 'cancelled' then
    insert into public.appointment_mail(appointment, kind, recipient, locale, starts_at, buddy_name)
      select new.id, 'buddy_cancelled', u.email, b.locale, new.starts_at, b.display_name
      from public.buddies b join auth.users u on u.id = b.id where b.id = new.buddy and u.email is not null;
  end if;
  return new;
end;
$$;
create trigger appointment_mail_event after insert or update of status on public.appointments
  for each row execute function public.queue_appointment_mail();

create function public.claim_appointment_mail()
returns setof public.appointment_mail language sql security definer set search_path = ''
as $$
  update public.appointment_mail m
  set available_at = now() + interval '3 minutes', attempts = attempts + 1,
      first_attempt_at = coalesce(first_attempt_at, now())
  where m.id in (
    select job.id from public.appointment_mail job
    where job.sent_at is null and job.available_at <= now() and job.attempts < 12
      and (job.first_attempt_at is null or job.first_attempt_at > now() - interval '23 hours')
    order by job.created_at limit 8 for update skip locked
  )
  returning m.*;
$$;

create function public.finish_appointment_mail(p_id uuid, p_attempt integer, p_error text default null)
returns void language sql security definer set search_path = ''
as $$
  update public.appointment_mail
  set sent_at = case when p_error is null then now() else null end,
      last_error = left(p_error,200),
      available_at = now() + make_interval(mins => least(60, attempts * attempts))
  where id = p_id and attempts = p_attempt and sent_at is null;
$$;

revoke execute on function public.available_slots(text), public.request_appointment(uuid,uuid,text,text,text,text),
  public.appointment_dashboard(), public.change_appointment(uuid,text,text),
  public.review_appointment(uuid,integer,text), public.add_availability(date,time),
  public.remove_availability(uuid), public.queue_appointment_mail(), public.claim_appointment_mail(),
  public.finish_appointment_mail(uuid,integer,text) from public, anon, authenticated;
grant execute on function public.available_slots(text) to anon, authenticated;
grant execute on function public.request_appointment(uuid,uuid,text,text,text,text), public.appointment_dashboard(),
  public.change_appointment(uuid,text,text), public.review_appointment(uuid,integer,text), public.add_availability(date,time),
  public.remove_availability(uuid) to authenticated;
grant execute on function public.claim_appointment_mail(), public.finish_appointment_mail(uuid,integer,text) to service_role;
