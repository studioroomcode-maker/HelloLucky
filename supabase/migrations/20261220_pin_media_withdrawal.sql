-- Apply after schema.sql, clover_photos.sql and lucky_letters.sql on a fresh database.
begin;

-- Keep backfill and trigger installation in one consistent snapshot.
lock table public.shared_finds, public.lucky_letters, public.letter_reports, storage.objects
  in share row exclusive mode;

create table if not exists public.clover_media_claims (
  path text primary key,
  pin_owner uuid,
  protected boolean not null default true,
  retired boolean not null default false
);
create table if not exists public.map_pin_retirements (
  owner_id uuid not null,
  pin_id uuid not null,
  photo_path text references public.clover_media_claims(path),
  primary key (owner_id, pin_id)
);
create table if not exists public.map_withdrawal_receipts (
  owner_id uuid not null,
  operation_id uuid not null,
  requested_pin uuid,
  matched boolean not null,
  photo_paths text[] not null,
  primary key (owner_id, operation_id)
);
alter table public.clover_media_claims enable row level security;
alter table public.map_pin_retirements enable row level security;
alter table public.map_withdrawal_receipts enable row level security;
revoke all on public.clover_media_claims, public.map_pin_retirements, public.map_withdrawal_receipts
  from public, anon, authenticated;

-- A current letter and all relays protect the same path. Old reports erased their path,
-- so an existing report makes pre-migration pin media ambiguous. Preserve it on first application.
insert into public.clover_media_claims (path)
  select distinct photo from public.lucky_letters where photo is not null
  on conflict (path) do nothing;
insert into public.clover_media_claims (path, pin_owner, protected)
  select user_id::text || '/' || id::text || '.jpg', user_id,
    exists (select 1 from public.letter_reports)
    from public.shared_finds where has_photo
  on conflict (path) do nothing;
insert into public.clover_media_claims (path)
  select name from storage.objects where bucket_id = 'clovers'
  on conflict (path) do nothing;

create or replace function public.claim_map_pin_media() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.map_pin_retirements where owner_id = new.user_id and pin_id = new.id) then
    raise exception 'retired_map_pin';
  end if;
  if new.has_photo then
    insert into public.clover_media_claims (path, pin_owner, protected)
    values (new.user_id::text || '/' || new.id::text || '.jpg', new.user_id, false)
    on conflict (path) do nothing;
  end if;
  return new;
end $$;

create or replace function public.protect_letter_media() returns trigger
language plpgsql security definer set search_path = '' as $$
declare is_retired boolean;
begin
  -- Protection stays even if a report, retention job or letter deletion removes the reference.
  if new.photo is not null then
    insert into public.clover_media_claims (path) values (new.photo)
    on conflict (path) do update set protected = true
    returning retired into is_retired;
    if is_retired then
      raise exception 'retired_clover_media';
    end if;
  end if;
  return new;
end $$;

create or replace function public.retire_map_pin_media() returns trigger
language plpgsql security definer set search_path = '' as $$
declare path_to_remove text;
begin
  -- The registry row serializes letter attachment against new deletion tickets.
  if old.has_photo then
    update public.clover_media_claims set retired = true
      where path = old.user_id::text || '/' || old.id::text || '.jpg'
        and pin_owner = old.user_id and not protected
      returning path into path_to_remove;
  end if;
  insert into public.map_pin_retirements (owner_id, pin_id, photo_path)
    values (old.user_id, old.id, path_to_remove) on conflict do nothing;
  return old;
end $$;

drop trigger if exists map_pin_claim_media on public.shared_finds;
create trigger map_pin_claim_media after insert on public.shared_finds
  for each row execute function public.claim_map_pin_media();
drop trigger if exists map_pin_retire_media on public.shared_finds;
create trigger map_pin_retire_media before delete on public.shared_finds
  for each row execute function public.retire_map_pin_media();
drop trigger if exists lucky_letter_protect_media on public.lucky_letters;
create trigger lucky_letter_protect_media before insert or update of photo on public.lucky_letters
  for each row execute function public.protect_letter_media();

create or replace function public.can_remove_retired_clover(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.clover_media_claims c
                 where c.path = p_path and c.pin_owner = (select auth.uid()) and c.retired and not c.protected)
$$;
create or replace function public.can_upload_clover(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.clover_media_claims c where c.path = p_path and c.retired)
$$;
revoke all on function public.can_remove_retired_clover(text), public.can_upload_clover(text) from public, anon;
grant execute on function public.can_remove_retired_clover(text), public.can_upload_clover(text) to authenticated;

drop policy if exists "clovers delete own" on storage.objects;
create policy "clovers delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'clovers' and public.can_remove_retired_clover(name));
-- The restrictive policies keep any other permissive Storage policies from broadening clover access.
drop policy if exists "clovers require retirement" on storage.objects;
create policy "clovers require retirement" on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'clovers' or public.can_remove_retired_clover(name));
drop policy if exists "clovers reject retired uploads" on storage.objects;
create policy "clovers reject retired uploads" on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'clovers' or public.can_upload_clover(name));
drop policy if exists "clovers reject retired replacements" on storage.objects;
create policy "clovers reject retired replacements" on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'clovers' or public.can_upload_clover(name))
  with check (bucket_id <> 'clovers' or public.can_upload_clover(name));

create or replace function public.withdraw_map_pins(p_owner_id uuid, p_operation_id uuid, p_pin_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare receipt public.map_withdrawal_receipts; paths text[]; matched_pin boolean := true;
begin
  if auth.uid() is null or p_owner_id is distinct from auth.uid() or p_operation_id is null then
    raise exception 'withdrawal_session_mismatch' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_owner_id::text, 0));
  select * into receipt from public.map_withdrawal_receipts
    where owner_id = p_owner_id and operation_id = p_operation_id;
  if found then
    if receipt.requested_pin is distinct from p_pin_id then raise exception 'withdrawal_operation_mismatch'; end if;
    return pg_catalog.jsonb_build_object('matched', receipt.matched, 'paths', receipt.photo_paths);
  end if;

  -- A replay reads the receipt first and never extends a bulk operation to a newer pin.
  delete from public.shared_finds where user_id = p_owner_id and (p_pin_id is null or id = p_pin_id);
  if p_pin_id is not null then
    matched_pin := exists (select 1 from public.map_pin_retirements
                            where owner_id = p_owner_id and pin_id = p_pin_id);
  end if;
  select coalesce(array_agg(r.photo_path order by r.photo_path), array[]::text[]) into paths
    from public.map_pin_retirements r
    where r.owner_id = p_owner_id and r.photo_path is not null
      and (p_pin_id is null or r.pin_id = p_pin_id)
      and exists (select 1 from storage.objects o where o.bucket_id = 'clovers' and o.name = r.photo_path);
  insert into public.map_withdrawal_receipts (owner_id, operation_id, requested_pin, matched, photo_paths)
    values (p_owner_id, p_operation_id, p_pin_id, matched_pin, paths);
  return pg_catalog.jsonb_build_object('matched', matched_pin, 'paths', paths);
end $$;

create or replace function public.confirm_map_pin_withdrawal(p_owner_id uuid, p_operation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare receipt public.map_withdrawal_receipts; pending_paths text[];
begin
  if auth.uid() is null or p_owner_id is distinct from auth.uid() then
    raise exception 'withdrawal_session_mismatch' using errcode = '42501';
  end if;
  select * into receipt from public.map_withdrawal_receipts
    where owner_id = p_owner_id and operation_id = p_operation_id;
  if not found then raise exception 'withdrawal_receipt_missing'; end if;
  select coalesce(array_agg(name order by name), array[]::text[]) into pending_paths
    from storage.objects where bucket_id = 'clovers' and name = any (receipt.photo_paths);
  return pg_catalog.jsonb_build_object('complete', receipt.matched and cardinality(pending_paths) = 0,
                                      'pendingPaths', pending_paths);
end $$;

revoke all on function public.claim_map_pin_media(), public.protect_letter_media(), public.retire_map_pin_media()
  from public, anon, authenticated;
revoke all on function public.withdraw_map_pins(uuid, uuid, uuid), public.confirm_map_pin_withdrawal(uuid, uuid)
  from public, anon;
grant execute on function public.withdraw_map_pins(uuid, uuid, uuid), public.confirm_map_pin_withdrawal(uuid, uuid)
  to authenticated;

commit;
