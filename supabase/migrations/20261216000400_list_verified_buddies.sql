create function public.list_buddy_after_reference_confirmation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  -- Serialize confirmations for the same buddy before counting references.
  perform 1 from public.buddies where id = new.buddy and not active for no key update;
  if found and public.verified_reference_count(new.buddy) >= 2 then
    update public.buddies set active = true where id = new.buddy;
  end if;
  return new;
end;
$$;

revoke execute on function public.list_buddy_after_reference_confirmation()
  from public, anon, authenticated;

create trigger list_buddy_after_whatsapp_confirmation
  after insert or update of verified_at, verified_by, revoked_at on public.whatsapp_references
  for each row when (new.verified_at is not null)
  execute function public.list_buddy_after_reference_confirmation();

create trigger list_buddy_after_legacy_confirmation
  after insert or update of verified_at, revoked_at on public.buddy_references
  for each row when (new.verified_at is not null)
  execute function public.list_buddy_after_reference_confirmation();

-- Active records activation history. The directory and booking functions also
-- check the current count, so a revoked reference immediately pauses eligibility.
update public.buddies
set active = true
where not active and public.verified_reference_count(id) >= 2;
