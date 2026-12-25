-- Apply after lucky_letters.sql and the clover media protection migration.
begin;

create table if not exists public.lucky_letter_send_receipts (
  owner_id uuid not null,
  operation_id uuid not null,
  request_digest bytea not null,
  letter_id uuid not null,
  primary key (owner_id, operation_id)
);
alter table public.lucky_letter_send_receipts enable row level security;
revoke all on public.lucky_letter_send_receipts from public, anon, authenticated;

create or replace function public.send_lucky_letter_once(p_operation_id uuid, p_message smallint,
  p_card smallint, p_origin text, p_lat double precision default null, p_lng double precision default null,
  p_parent uuid default null, p_nick smallint default null, p_photo text default null, p_owner_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  payload_digest bytea;
  existing public.lucky_letter_send_receipts;
  sent_letter uuid;
begin
  if me is null or (p_owner_id is not null and p_owner_id <> me) then
    raise exception 'letter_send_session_mismatch' using errcode = '42501';
  end if;
  if p_operation_id is null then raise exception 'invalid_letter_operation'; end if;
  -- Keep the receipt compact and avoid storing another copy of location and attachment inputs.
  payload_digest := pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_message, p_card, p_origin, p_lat, p_lng, p_parent, p_nick, p_photo)::text, 'UTF8'));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me::text, 1));
  select * into existing from public.lucky_letter_send_receipts
    where owner_id = me and operation_id = p_operation_id;
  if found then
    if existing.request_digest is distinct from payload_digest then raise exception 'letter_send_operation_mismatch'; end if;
    return existing.letter_id;
  end if;
  sent_letter := public.send_lucky_letter(p_message, p_card, p_origin, p_lat, p_lng, p_parent, p_nick, p_photo);
  insert into public.lucky_letter_send_receipts (owner_id, operation_id, request_digest, letter_id)
    values (me, p_operation_id, payload_digest, sent_letter);
  return sent_letter;
end $$;

create or replace function public.get_lucky_letter_send_receipt(p_operation_id uuid, p_owner_id uuid default null)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); result uuid;
begin
  if me is null or (p_owner_id is not null and p_owner_id <> me) then
    raise exception 'letter_send_session_mismatch' using errcode = '42501';
  end if;
  select letter_id into result from public.lucky_letter_send_receipts where owner_id = me and operation_id = p_operation_id;
  return result;
end $$;

create or replace function public.list_my_thanks()
returns table (letter uuid, message_key smallint, card_key smallint, thanks_key smallint, thanks_city text)
language sql stable security definer set search_path = '' as $$
  select l.id, l.message_key, l.card_key, l.thanks_key, l.thanks_city
    from public.lucky_letters l
    where l.sender = (select auth.uid()) and l.thanked_at is not null and l.thanks_seen_at is null
    order by l.thanked_at, l.id limit 200
$$;

create or replace function public.ack_my_thanks(p_letters uuid[]) returns void
language sql security definer set search_path = '' as $$
  update public.lucky_letters l set thanks_seen_at = now()
    where l.sender = (select auth.uid()) and l.thanked_at is not null and l.thanks_seen_at is null
      and l.id = any(p_letters)
$$;

revoke all on function public.send_lucky_letter_once(uuid, smallint, smallint, text, double precision,
  double precision, uuid, smallint, text, uuid), public.get_lucky_letter_send_receipt(uuid, uuid),
  public.list_my_thanks(), public.ack_my_thanks(uuid[]) from public, anon;
grant execute on function public.send_lucky_letter_once(uuid, smallint, smallint, text, double precision,
  double precision, uuid, smallint, text, uuid), public.get_lucky_letter_send_receipt(uuid, uuid),
  public.list_my_thanks(), public.ack_my_thanks(uuid[]) to authenticated;

commit;
