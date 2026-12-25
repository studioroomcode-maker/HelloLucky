-- Apply after 20261220_pin_media_withdrawal.sql.
begin;

create table if not exists public.map_publish_receipts (
  owner_id uuid not null,
  operation_id uuid not null,
  pin_id uuid not null,
  has_photo boolean,
  published_payload jsonb,
  cancelled_at timestamptz,
  primary key (owner_id, operation_id),
  unique (owner_id, pin_id),
  check (has_photo is not null or cancelled_at is not null)
);
alter table public.map_publish_receipts enable row level security;
revoke all on public.map_publish_receipts from public, anon, authenticated;

-- Storage uploads already in progress must commit their catalog entry before a preparation can be retired,
-- or see the committed retirement when they try to add it. Older uploading clients can still use fresh paths.
create or replace function public.can_upload_clover(p_path text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare is_retired boolean;
begin
  select c.retired into is_retired from public.clover_media_claims c where c.path = p_path for share;
  return not coalesce(is_retired, false);
end $$;

create or replace function public.prepare_map_pin(p_operation_id uuid, p_id uuid, p_has_photo boolean,
  p_owner_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  receipt public.map_publish_receipts;
  photo_path text := me::text || '/' || p_id::text || '.jpg';
begin
  if me is null or (p_owner_id is not null and p_owner_id <> me) then
    raise exception 'map_post_session_mismatch' using errcode = '42501';
  end if;
  if p_operation_id is null or p_id is null or p_has_photo is null then raise exception 'invalid_map_post'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me::text, 0));
  if exists (select 1 from public.map_pin_retirements where owner_id = me and pin_id = p_id) then
    raise exception 'retired_map_pin';
  end if;

  select * into receipt from public.map_publish_receipts where owner_id = me and operation_id = p_operation_id;
  if found then
    if receipt.cancelled_at is not null then raise exception 'retired_map_pin'; end if;
    if receipt.pin_id is distinct from p_id or receipt.has_photo is distinct from p_has_photo then
      raise exception 'map_post_operation_mismatch';
    end if;
    return receipt.pin_id;
  end if;

  if exists (select 1 from public.shared_finds where id = p_id)
    or exists (select 1 from public.map_publish_receipts where owner_id = me and pin_id = p_id) then
    raise exception 'map_pin_already_claimed';
  end if;
  if p_has_photo then
    if exists (select 1 from storage.objects where bucket_id = 'clovers' and name = photo_path) then
      raise exception 'map_pin_photo_already_exists';
    end if;
    insert into public.clover_media_claims (path, pin_owner, protected)
      values (photo_path, me, false) on conflict do nothing;
    if not found then raise exception 'map_pin_photo_already_claimed'; end if;
  end if;
  insert into public.map_publish_receipts (owner_id, operation_id, pin_id, has_photo)
    values (me, p_operation_id, p_id, p_has_photo);
  return p_id;
end $$;

create or replace function public.publish_map_pin(p_operation_id uuid, p_id uuid,
  p_latitude double precision, p_longitude double precision, p_place text, p_found_at timestamptz, p_has_photo boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  receipt public.map_publish_receipts;
  payload jsonb := pg_catalog.jsonb_build_array(p_latitude, p_longitude, p_place, extract(epoch from p_found_at));
begin
  if me is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me::text, 0));
  select * into receipt from public.map_publish_receipts
    where owner_id = me and operation_id = p_operation_id;
  if not found then raise exception 'map_post_preparation_missing'; end if;
  if receipt.cancelled_at is not null
    or exists (select 1 from public.map_pin_retirements where owner_id = me and pin_id = p_id) then
    raise exception 'retired_map_pin';
  end if;
  if receipt.pin_id is distinct from p_id or receipt.has_photo is distinct from p_has_photo then
    raise exception 'map_post_operation_mismatch';
  end if;
  if receipt.published_payload is not null then
    if receipt.published_payload is distinct from payload then raise exception 'map_post_operation_mismatch'; end if;
    return p_id;
  end if;
  if p_has_photo and not exists (select 1 from storage.objects
      where bucket_id = 'clovers' and name = me::text || '/' || p_id::text || '.jpg') then
    raise exception 'map_pin_photo_missing';
  end if;
  insert into public.shared_finds (id, user_id, latitude, longitude, place, found_at, has_photo)
    values (p_id, me, p_latitude, p_longitude, p_place, p_found_at, p_has_photo);
  update public.map_publish_receipts set published_payload = payload
    where owner_id = me and operation_id = p_operation_id;
  return p_id;
end $$;

create or replace function public.cancel_map_post(p_owner_id uuid, p_operation_id uuid, p_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  receipt public.map_publish_receipts;
  path_to_remove text;
begin
  if me is null or p_owner_id is distinct from me then
    raise exception 'withdrawal_session_mismatch' using errcode = '42501';
  end if;
  if p_operation_id is null or p_id is null then raise exception 'invalid_map_post'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me::text, 0));
  select * into receipt from public.map_publish_receipts where owner_id = me and operation_id = p_operation_id;
  if found then
    if receipt.pin_id is distinct from p_id then raise exception 'map_post_operation_mismatch'; end if;
    update public.map_publish_receipts set cancelled_at = coalesce(cancelled_at, now())
      where owner_id = me and operation_id = p_operation_id;
    delete from public.shared_finds where user_id = me and id = p_id;
    if receipt.has_photo then
      update public.clover_media_claims set retired = true
        where path = me::text || '/' || p_id::text || '.jpg' and pin_owner = me and not protected
        returning path into path_to_remove;
    end if;
  else
    if exists (select 1 from public.map_publish_receipts where owner_id = me and pin_id = p_id)
      or exists (select 1 from public.shared_finds where user_id = me and id = p_id) then
      raise exception 'map_post_operation_mismatch';
    end if;
    -- A cancellation can arrive before preparation. This reserves the pin ID without claiming an unknown object.
    insert into public.map_publish_receipts (owner_id, operation_id, pin_id, cancelled_at)
      values (me, p_operation_id, p_id, now());
  end if;
  insert into public.map_pin_retirements (owner_id, pin_id, photo_path) values (me, p_id, path_to_remove)
    on conflict do nothing;
  return p_id;
end $$;

revoke all on function public.prepare_map_pin(uuid, uuid, boolean, uuid),
  public.publish_map_pin(uuid, uuid, double precision, double precision, text, timestamptz, boolean),
  public.cancel_map_post(uuid, uuid, uuid) from public, anon;
grant execute on function public.prepare_map_pin(uuid, uuid, boolean, uuid),
  public.publish_map_pin(uuid, uuid, double precision, double precision, text, timestamptz, boolean),
  public.cancel_map_post(uuid, uuid, uuid) to authenticated;

commit;
