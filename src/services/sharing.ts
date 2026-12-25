import { completeSend, deliver, type Delivery, letterEvent, outbox, recordDelivery } from './letterEvents';
/**
 * Lucky Map: the spot (pin) of AI-confirmed finds a user chooses to publish, with the find's small clover
 * close-up (never the original photo). Anonymous Supabase account per install, created on first share; no login UI.
 * Server rules live in supabase/schema.sql and supabase/clover_photos.sql.
 */
import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { createClient } from '@supabase/supabase-js';
import { getCalendars } from 'expo-localization';

import { BACKEND } from '../config/backend';
import type { Hop } from '../letters';
import {
  getFind,
  getSettings,
  mutateJournal,
  journalGeneration,
  journalSnapshot,
  MAP_RULES,
  updateSettings,
  type Find,
} from './findsStore';
import { isPost, jobs, worker, finishJob, cancelJob, type MapJob } from './shareQueue';
import { consumeCapture } from './newCapture';
import { cityCenter } from './location';
import { randomNickname } from '../nicknames';
import { OWNER_USER_ID, SAMPLE_JOURNEYS, SAMPLE_LETTER, WORLD_JOURNEY } from '../sampleJourneys';

export const sharingAvailable = Boolean(BACKEND.url && BACKEND.anonKey);

const supabase = createClient(BACKEND.url || 'https://unconfigured.invalid', BACKEND.anonKey || 'unconfigured', {
  auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
});

export type SharedFind = {
  id: string;
  user_id: string;
  latitude: number;
  longitude: number;
  place: string | null;
  found_at: string;
  has_photo: boolean;
  /** Hidden for everyone after enough reports (report_find). */
  hidden: boolean;
};

const BUCKET = 'clovers';

/** Public URL of a pin's clover close-up, or undefined when it has none or was hidden by reports. */
export function cloverPhotoUrl(item: SharedFind) {
  return item.has_photo && !item.hidden
    ? `${BACKEND.url}/storage/v1/object/public/${BUCKET}/${item.user_id}/${item.id}.jpg`
    : undefined;
}

/** Public URL of the clover close-up a letter carries (`<user>/<uuid>.jpg`). */
export const letterPhotoUrl = (path: string) => `${BACKEND.url}/storage/v1/object/public/${BUCKET}/${path}`;

/** Uploads a clover close-up to my folder of the public clovers bucket. */
async function uploadClover(uri: string, path: string, purpose: 'map' | 'letter') {
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const bytes = Uint8Array.from(globalThis.atob(base64), (c) => c.charCodeAt(0));
  // A withdrawn pin may disappear moments after publication. Request revalidation
  // for new map photos without changing delivery of existing letter attachments.
  const { error } = await supabase.storage.from(BUCKET).upload(path, bytes, {
    contentType: 'image/jpeg',
    ...(purpose === 'map' ? { cacheControl: '0' } : {}),
  });
  if (error) throw error;
}

/** Random v4 id, so the photo can be uploaded under the pin's id before the (immutable) row exists. */
function uuid() {
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export type Bounds = { south: number; north: number; west: number; east: number };

export function canShare(find: Find) {
  return (
    find.aiDetected &&
    !find.privateOnly &&
    Number.isFinite(find.latitude) &&
    Math.abs(find.latitude!) <= 90 &&
    Number.isFinite(find.longitude) &&
    Math.abs(find.longitude!) <= 180
  );
}

let signingIn: Promise<string> | undefined;
function myUserId(): Promise<string> {
  return (signingIn ??= (async () => {
    const existing = await currentUserId();
    if (existing) return existing;
    const { data, error } = await supabase.auth.signInAnonymously();
    if (error || !data.user) throw error ?? Error('No account');
    return data.user.id;
  })().finally(() => {
    signingIn = undefined;
  }));
}

export async function currentUserId(): Promise<string | undefined> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session?.user.id;
}

async function requireOwner(owner: string) {
  if ((await currentUserId()) !== owner) throw Error('Account changed');
}

function currentPost(j: MapJob) {
  const f = getFind(j.find!),
    s = getSettings();
  if (
    !f ||
    !canShare(f) ||
    journalGeneration() !== j.generation ||
    f.sharedId ||
    s.mapRules !== MAP_RULES ||
    !s.saveLocation ||
    (j.auto && (!s.autoPublish || !f.locationConfirmed))
  )
    throw Error('Publication invalidated');
  return f;
}

async function publish(j: MapJob) {
  const eligible = async () => {
    await requireOwner(j.owner);
    if (!(await jobs()).some((row) => row.op === j.op && isPost(row))) throw Error('Cancelled');
    return currentPost(j);
  };
  const args = { p_operation_id: j.post, p_id: j.pin };
  const first = await eligible();
  const prepared = await supabase.rpc('prepare_map_pin', {
    ...args,
    p_has_photo: !!first.cloverUri,
    p_owner_id: j.owner,
  });
  if (prepared.error || prepared.data !== j.pin) throw prepared.error ?? Error('No receipt');
  const { cloverUri } = await eligible();
  if (cloverUri) await uploadClover(cloverUri, j.owner + '/' + j.pin + '.jpg', 'map');
  await jobs((rows) => rows.map((r) => (r.op === j.op && isPost(r) ? { ...r, phase: 'publishing' } : r)));
  const f = await eligible();
  const result = await supabase.rpc('publish_map_pin', {
    ...args,
    p_latitude: f.latitude,
    p_longitude: f.longitude,
    p_place: f.place?.slice(0, 120) ?? null,
    p_found_at: f.createdAt,
    p_has_photo: !!cloverUri,
  });
  if (result.error || result.data !== j.pin) throw result.error ?? Error('No publication receipt');
  await eligible();
  await mutateJournal(
    'publish',
    (d) => {
      currentPost(j);
      return {
        ...d,
        finds: d.finds.map((row) => (row.id === j.find ? { ...row, sharedId: j.pin, sharedOwner: j.owner } : row)),
      };
    },
    j.generation,
  );
  await finishJob(j.op, 'publishing');
}

const posting = new Set<string>();
export async function shareFind(find: Find, auto = false) {
  const generation = journalGeneration(),
    key = generation + '/' + find.id;
  if (posting.has(key) || !canShare(find) || find.photoUri !== getFind(find.id)?.photoUri) throw Error('Unavailable');
  if (auto && !consumeCapture(find.id, generation)) throw Error('Not a new capture');
  posting.add(key);
  try {
    const settings = getSettings();
    if (settings.mapRules !== MAP_RULES || !settings.saveLocation || (auto && !settings.autoPublish))
      throw Error('Consent required');
    const j: MapJob = {
      op: uuid(),
      owner: await myUserId(),
      pin: uuid(),
      post: uuid(),
      phase: 'preparing',
      find: find.id,
      generation,
      auto,
    };
    return await worker(async () => {
      await requireOwner(j.owner);
      await jobs((rows) => {
        currentPost(j);
        if (rows.some((r) => r.owner === j.owner && (r.phase === 'all' || r.find === find.id)))
          throw Error('Withdrawal pending');
        return [...rows, j];
      });
      try {
        await publish(j);
        return j.pin!;
      } catch (e) {
        await jobs((rows) => rows.map((r) => (r.op === j.op ? cancelJob(r) : r)));
        void retryShareQueue(false).catch(() => {});
        throw e;
      }
    });
  } finally {
    posting.delete(key);
  }
}

/** Withdraws the server's fixed target set. Retries must reuse the same owner and operation ID. */
export async function withdrawMapPins(ownerId: string, operationId: string, pinId?: string) {
  const checkOwner = async () => {
    if ((await currentUserId()) !== ownerId) throw new Error('sharing: withdrawal session mismatch');
  };
  await checkOwner();
  const args = { p_owner_id: ownerId, p_operation_id: operationId };
  const { data: receipt, error } = await supabase.rpc('withdraw_map_pins', { ...args, p_pin_id: pinId ?? null });
  if (error) throw error;
  if (receipt?.matched !== true || !Array.isArray(receipt.paths)) {
    throw new Error('sharing: withdrawal target could not be verified');
  }
  const photoName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
  const allowedPaths = new Set(receipt.paths);

  const checkReceipt = async () => {
    await checkOwner();
    const { data, error: confirmError } = await supabase.rpc('confirm_map_pin_withdrawal', args);
    if (confirmError) throw confirmError;
    await checkOwner();
    if (
      typeof data?.complete !== 'boolean' ||
      !Array.isArray(data.pendingPaths) ||
      data.complete !== (data.pendingPaths.length === 0) ||
      data.pendingPaths.some(
        (path: unknown) =>
          typeof path !== 'string' ||
          !allowedPaths.has(path) ||
          !path.startsWith(`${ownerId}/`) ||
          !photoName.test(path.slice(ownerId.length + 1)) ||
          (pinId !== undefined && path !== `${ownerId}/${pinId}.jpg`),
      )
    ) {
      throw new Error('sharing: invalid withdrawal receipt');
    }
    return data as { complete: boolean; pendingPaths: string[] };
  };

  const initial = await checkReceipt();
  if (initial.complete) return;
  for (let start = 0; start < initial.pendingPaths.length; start += 100) {
    await checkOwner();
    const { error: removeError } = await supabase.storage
      .from(BUCKET)
      .remove(initial.pendingPaths.slice(start, start + 100));
    if (removeError) throw removeError;
  }
  if (!(await checkReceipt()).complete) throw new Error('sharing: withdrawal media still exists');
}

export async function pendingShareStatus(expectedOwner?: string) {
  const owner = await currentUserId();
  if (expectedOwner !== undefined && owner !== expectedOwner) throw Error('Account changed');
  const count = (await jobs()).filter((j) => j.owner === owner && !isPost(j)).length;
  if (owner !== (await currentUserId())) throw Error('Account changed');
  return { owner, count };
}

export async function pendingShares() {
  return (await pendingShareStatus()).count;
}

/** The retry button belongs to the account whose pending count was displayed. */
export async function retryPendingShares(owner: string | undefined) {
  if (!owner) throw Error('Missing owner');
  await retryShareQueue(true, owner);
  return pendingShareStatus(owner);
}

export async function retryShareQueue(force = true, expectedOwner?: string) {
  const owner = await currentUserId();
  if (expectedOwner !== undefined && owner !== expectedOwner) throw Error('Account changed');
  if (!owner) return;
  return worker(async () => {
    if (expectedOwner !== undefined) await requireOwner(expectedOwner);
    for (const item of await jobs()) {
      if (item.owner !== owner || (!force && (item.failure === 'permission' || (item.next ?? 0) > Date.now())))
        continue;
      const j = isPost(item) ? cancelJob(item) : item;
      if (isPost(item)) {
        // Process death after a confirmed local commit needs only receipt cleanup.
        const linked = journalGeneration() === item.generation && getFind(item.find!)?.sharedId === item.pin;
        if (linked) {
          await finishJob(item.op, item.phase);
          continue;
        }
        await jobs((rows) => rows.map((r) => (r.op === item.op ? j : r)));
      }
      try {
        await requireOwner(owner);
        if (j.phase === 'cancel') {
          const response = await supabase.rpc('cancel_map_post', {
            p_owner_id: owner,
            p_operation_id: j.post,
            p_id: j.pin,
          });
          if (response.error || response.data !== j.pin) throw response.error ?? Error('Missing cancel receipt');
        }
        await withdrawMapPins(owner, j.op, j.pin);
        await requireOwner(owner);
        if (j.generation === journalGeneration())
          await mutateJournal(
            'withdraw',
            (d) => {
              const touched = (f: Find) =>
                f.sharedId &&
                (j.pin ? j.pin === f.sharedId && (!f.sharedOwner || f.sharedOwner === owner) : f.sharedOwner === owner);
              return d.finds.some(touched)
                ? {
                    ...d,
                    finds: d.finds.map((f) => (touched(f) ? { ...f, sharedId: undefined, sharedOwner: undefined } : f)),
                  }
                : d;
            },
            j.generation,
          );
        await finishJob(j.op, j.phase);
      } catch (error) {
        const attempts = (j.attempts ?? 0) + 1;
        // Storage errors carry the HTTP status separately from PostgREST's SQL code.
        const response = error as { code?: string; status?: number; statusCode?: string } | null;
        const denied =
          [response?.code, response?.status, response?.statusCode].some((value) =>
            ['42501', '401', '403'].includes(String(value)),
          ) ||
          /target could not/.test(String(error));
        await jobs((rows) =>
          rows.map((r) =>
            r.op !== j.op
              ? r
              : {
                  ...r,
                  attempts,
                  failure: denied ? 'permission' : 'network',
                  next: Date.now() + Math.min(3600000, 5000 * 2 ** Math.min(attempts, 10)),
                },
          ),
        );
      }
    }
  });
}

async function withdraw(find?: Find, localDelete = false, expectedOwner?: string) {
  const generation = journalGeneration();
  const owner = await currentUserId();
  if (!find && owner !== expectedOwner) throw Error('Account changed');
  const current = find ? getFind(find.id) : undefined;
  if (find && (!current || current.photoUri !== find.photoUri)) throw Error('Stale find');
  if (!owner) {
    if (!localDelete || current?.sharedId || (!find && journalSnapshot().finds.some((f) => f.sharedId)))
      throw Error('Missing owner');
    return true;
  }
  if (current?.sharedOwner && current.sharedOwner !== owner) throw Error('Missing owner');
  if (!find) await updateSettings({ autoPublish: false });
  await requireOwner(owner);
  const pin = current?.sharedId;
  const rows = await jobs((rows) => {
    if (journalGeneration() !== generation) throw Error('Stale journal');
    const result = rows.map((r) =>
      r.owner === owner && isPost(r) && (!find || r.find === find.id) ? cancelJob(r) : r,
    );
    // Legacy links require an individual server receipt. Account-wide success proves
    // nothing about who owned an unverified pin from an older install.
    if (!find)
      for (const old of journalSnapshot().finds) {
        if (old.sharedId && !old.sharedOwner && !result.some((r) => r.owner === owner && r.pin === old.sharedId))
          result.push({ op: uuid(), owner, pin: old.sharedId, find: old.id, generation, phase: 'withdraw' });
      }
    if ((!find || pin) && !result.some((r) => r.owner === owner && (r.phase === 'all' || (pin && r.pin === pin))))
      result.push({ op: uuid(), owner, pin, find: find?.id, generation, phase: find ? 'withdraw' : 'all' });
    return result;
  });
  const matches = (r: MapJob) =>
    r.owner === owner && (!find || r.phase === 'all' || r.find === find.id || (!!pin && pin === r.pin));
  if (!rows.some(matches)) return true;
  await retryShareQueue();
  return !(await jobs()).some(matches);
}
export const unshareFind = (find: Find, localDelete = false) => withdraw(find, localDelete);
export function unshareAll(finds: Find[], localDelete = false) {
  return currentUserId().then((owner) => {
    if (localDelete && finds.some((f) => f.sharedOwner && owner !== f.sharedOwner)) throw Error('Account mismatch');
    return withdraw(undefined, localDelete, owner);
  });
}

export async function disableAuto() {
  await updateSettings({ autoPublish: false });
  const owner = await currentUserId();
  await jobs((rows) => rows.map((r) => (isPost(r) && r.owner === owner && r.auto ? cancelJob(r) : r)));
  await retryShareQueue(false);
}

/** Pins in `bounds`, optionally only one person's (`user`). */
export async function fetchShared(bounds: Bounds, user?: string, limit = 500): Promise<SharedFind[]> {
  const query = (west: number, east: number) => {
    let q = supabase
      .from('shared_finds')
      .select('id, user_id, latitude, longitude, place, found_at, has_photo, hidden')
      .gte('latitude', bounds.south)
      .lte('latitude', bounds.north)
      .gte('longitude', west)
      .lte('longitude', east);
    if (user) q = q.eq('user_id', user);
    return q.order('created_at', { ascending: false }).limit(limit);
  };
  // A view crossing the antimeridian (west > east) is two longitude ranges.
  const parts =
    bounds.west <= bounds.east
      ? [query(bounds.west, bounds.east)]
      : [query(bounds.west, 180), query(-180, bounds.east)];
  const results = await Promise.all(parts);
  const failed = results.find((r) => r.error);
  if (failed?.error) throw failed.error;
  return results.flatMap((r) => (r.data ?? []) as SharedFind[]);
}

/** Reports a pin's photo; the server hides it for everyone after a few reports (supabase/clover_photos.sql). */
export async function reportFind(id: string) {
  await myUserId();
  const { error } = await supabase.rpc('report_find', { p_find: id });
  if (error) throw error;
}

// ── Lucky letters: curated luck to a random stranger (supabase/lucky_letters.sql) ──

export type LuckyLetter = {
  owner?: string;
  generation?: string;
  id: string;
  message_key: number;
  card_key: number;
  origin: string | null;
  delivered_at: string | null;
  hops: number;
  route: Hop[];
  homecoming: boolean;
  /** Hello Luck's own cheer for someone nobody wrote to lately: no sender to thank. */
  from_app?: boolean;
};

/** Where the sender is: city name plus a point the server rounds to 0.1° (≈11 km). */
export type Place = { city?: string; lat?: number; lng?: number };

/** The name id my letters go out under, picked at random the first time it is needed. */
export async function myNickname() {
  const { nickname } = getSettings();
  if (nickname >= 0) return nickname;
  const picked = randomNickname();
  await updateSettings({ nickname: picked });
  return picked;
}

const sending = new Set<string>();
const sendKey = (generation: string, id: string) => generation + '/' + id;
export async function shareWithFriend(
  findId: string,
  action: () => Promise<boolean>,
  generation = journalGeneration(),
) {
  const key = sendKey(generation, findId);
  const find = getFind(findId);
  if (sending.has(key) || !find || find.luckSent || find.privateOnly || generation !== journalGeneration())
    throw Error('Unavailable');
  sending.add(key);
  const op = uuid();
  try {
    if ((await deliver(() => outbox())).some((j) => j.findId === findId && j.generation === generation))
      throw Error('Pending');
    if (!(await action())) return false;
    await completeSend({ owner: 'device', operationId: op, findId, generation, channel: 'friend' });
    return true;
  } finally {
    sending.delete(key);
  }
}

async function receipt(j: Delivery) {
  await requireOwner(j.owner);
  const { data, error } = await supabase.rpc('get_lucky_letter_send_receipt', {
    p_operation_id: j.op,
    p_owner_id: j.owner,
  });
  if (error) throw error;
  await requireOwner(j.owner);
  return data as string | null;
}
async function confirmDelivery(j: Delivery, id: string) {
  try {
    await requireOwner(j.owner);
    await recordDelivery(j, id);
  } catch {
    throw Error('sent_pending');
  }
  return id;
}
export function retryDeliveries() {
  return deliver(async () => {
    const owner = await currentUserId();
    if (!owner) return;
    for (const job of await outbox()) {
      if (job.owner !== owner || !job.submitted) continue;
      const id = await receipt(job);
      if (id) await confirmDelivery(job, id);
    }
  });
}

/** Stable operations survive transport failures. Background recovery reads receipts only. */
export async function sendLuckyLetter(
  message: number,
  card: number,
  _place?: Place,
  parent?: string,
  findId?: string,
  generation = journalGeneration(),
) {
  if (!parent && !findId) throw Error('Missing source');
  const key = sendKey(generation, findId ?? parent!);
  if (sending.has(key)) throw Error('Pending');
  sending.add(key);
  try {
    return await deliver(async () => {
      const owner = await myUserId();
      const validate = () => {
        const f = findId ? getFind(findId) : undefined;
        if (
          generation !== journalGeneration() ||
          (findId && (!f || f.privateOnly || f.luckSent)) ||
          (parent && getSettings().events?.[owner + '/send/' + parent])
        )
          throw Error('Expired send');
        return f;
      };
      const f = validate();
      let j = (await outbox()).find(
        (r) => r.owner === owner && r.generation === generation && r.findId === findId && r.parent === parent,
      );
      if (j?.submitted) {
        const id = await receipt(j);
        if (id) return confirmDelivery(j, id);
        if (j.message !== message || j.card !== card) throw Error('Delivery unknown');
      }
      if (!j || !j.submitted) {
        const previous = j;
        j = {
          owner,
          generation,
          op: previous?.op ?? uuid(),
          findId,
          parent,
          message,
          card,
          nickname: await myNickname(),
          photo: !!f?.cloverUri,
        };
        const entry = j;
        await outbox((rows) => [...rows.filter((r) => r.op !== entry.op), entry]);
        await requireOwner(owner);
        const crop = validate()?.cloverUri;
        if (crop) {
          try {
            await uploadClover(crop, owner + '/' + j.op + '.jpg', 'letter');
          } catch (e) {
            if (String((e as { statusCode?: string }).statusCode) !== '409') throw e;
          }
        }
        const submitted = { ...entry, submitted: true };
        await outbox((rows) => rows.map((r) => (r.op === entry.op ? submitted : r)));
      }
      await requireOwner(owner);
      validate();
      const { data, error } = await supabase.rpc('send_lucky_letter_once', {
        p_owner_id: owner,
        p_operation_id: j.op,
        p_message: j.message,
        p_card: j.card,
        p_nick: j.nickname,
        p_parent: j.parent ?? null,
        p_photo: j.photo ? owner + '/' + j.op + '.jpg' : null,
        p_origin: null,
        p_lat: null,
        p_lng: null,
      });
      if (error || !data) {
        const id = await receipt(j);
        if (id) return confirmDelivery(j, id);
        // Only a definitive server refusal and an empty receipt unlock a different send.
        if (error && /^(?:rate_limit|already_relayed)$/.test(error.message)) {
          const rejected = j.op;
          await outbox((rows) => rows.filter((item) => item.op !== rejected));
        }
        throw error ?? Error('Delivery unknown');
      }
      return confirmDelivery(j, data as string);
    });
  } finally {
    sending.delete(key);
  }
}

/** Marks this install as present (so it can receive), adopts a waiting letter, and returns arrived unopened mail. */
export async function checkMailbox(lang: string): Promise<LuckyLetter[]> {
  const owner = await myUserId(),
    generation = journalGeneration();
  const tz = getCalendars()[0]?.timeZone ?? null;
  const { data, error } = await supabase.rpc('check_mailbox', { p_lang: lang, p_tz: tz });
  if (error) throw error;
  await requireOwner(owner);
  if (journalGeneration() !== generation) return [];
  return (data ?? []).map((l: LuckyLetter) => ({ ...l, owner, generation }));
}

export async function openLetter({ id, owner, generation, homecoming }: LuckyLetter) {
  if (!owner || !generation) throw Error('Missing owner');
  await requireOwner(owner);
  await letterEvent(owner, id, 'opened', generation, homecoming);
  await requireOwner(owner);
  const { error } = await supabase.rpc('open_letter', { p_letter: id });
  if (error) throw error;
}

export async function thankLetter({ id, owner, generation }: LuckyLetter, sticker: number) {
  if (!owner || generation !== journalGeneration()) throw Error('Stale message');
  await requireOwner(owner);
  const { error } = await supabase.rpc('thank_letter', { p_letter: id, p_sticker: sticker, p_city: null });
  if (error) throw error;
  await requireOwner(owner);
  await letterEvent(owner, id, 'sentThanks', generation);
}

/** Reports a letter I received: the server blocks its sender for me and takes its clover photo down (supabase/lucky_letters.sql). */
export async function reportLetter(id: string) {
  const { error } = await supabase.rpc('report_letter', { p_letter: id });
  if (error) throw error;
}

export type Thanks = {
  letter: string;
  message_key: number;
  card_key: number;
  thanks_key: number;
  thanks_city: string | null;
};

const presented = new Set<string>();

export async function myThanks(): Promise<Thanks[]> {
  const generation = journalGeneration(),
    owner = await myUserId();
  const { data, error } = await supabase.rpc('list_my_thanks', {});
  if (error) throw error;
  for (const item of (data ?? []) as Thanks[]) {
    await requireOwner(owner);
    const { letter, message_key, card_key, thanks_key, thanks_city } = item;
    await letterEvent(owner, letter, 'thanks', generation, false, {
      owner,
      letter,
      message_key,
      card_key,
      thanks_key,
      thanks_city,
    });
  }
  if (data?.length) {
    await requireOwner(owner);
    if (generation !== journalGeneration()) return [];
    // The local inbox survives a restart between acknowledgement and presentation.
    await supabase.rpc('ack_my_thanks', { p_letters: data.map((r: Thanks) => r.letter) });
  }
  await requireOwner(owner);
  if (generation !== journalGeneration()) return [];
  const fresh: Thanks[] = [];
  for (const [key, item] of Object.entries(getSettings().pendingThanks ?? {})) {
    if (item.owner !== owner || presented.has(key)) continue;
    presented.add(key);
    fresh.push(item);
  }
  return fresh;
}

export async function dismissThanks(item: Thanks) {
  const generation = journalGeneration(),
    owner = await currentUserId();
  if (!owner) return;
  const key = owner + '/thanks/' + item.letter;
  await mutateJournal(
    'dismiss thanks',
    (d) => {
      if (d.settings.pendingThanks?.[key]?.owner !== owner) return d;
      const pendingThanks = { ...d.settings.pendingThanks };
      delete pendingThanks[key];
      return { ...d, settings: { ...d.settings, pendingThanks } };
    },
    generation,
  );
  presented.delete(key);
}

export type KeptLetter = {
  letter: string;
  message_key: number;
  card_key: number;
  origin: string | null;
  hops: number;
  route: Hop[];
  homecoming: boolean;
  delivered_at: string;
  relayed: boolean;
  thanked: boolean;
  /** The sender's clover close-up (letterPhotoUrl), if the letter carries one. */
  photo?: string | null;
  from_app?: boolean;
};

/** The clover a received letter shows; the samples borrow `latest`, my newest clover. */
export const letterClover = (item: KeptLetter, latest?: string) =>
  item.letter.startsWith('sample-') ? latest : item.photo ? letterPhotoUrl(item.photo) : undefined;

export async function myLetters(): Promise<KeptLetter[]> {
  const me = await myUserId();
  const { data, error } = await supabase.rpc('my_letters');
  if (error) throw error;
  const letters = (data ?? []) as KeptLetter[];
  return __DEV__ || me === OWNER_USER_ID ? [SAMPLE_LETTER, ...letters] : letters;
}

export type Journey = {
  chain: string;
  message_key: number;
  card_key: number;
  hops: number;
  route: Hop[];
  came_home: boolean;
  started_by_me: boolean;
  updated_at: string;
};

/** Every relay chain I took part in, at its furthest point. */
export async function myJourneys(placeStops = true): Promise<Journey[]> {
  const me = await myUserId();
  const { data, error } = await supabase.rpc('my_journeys');
  if (error) throw error;
  const journeys = (data ?? []) as Journey[];
  if (__DEV__ || me === OWNER_USER_ID) journeys.push(WORLD_JOURNEY);
  if (__DEV__) journeys.push(...SAMPLE_JOURNEYS);
  await requireOwner(me);
  if (!placeStops) return journeys;
  // Stops are stored rounded to 0.1° (privacy); pin each at its city's center so it lands where the name says.
  const placed = await Promise.all(
    journeys.map(async (j) => ({
      ...j,
      route: await Promise.all(
        j.route.map(async (hop) => {
          if (!hop.c || typeof hop.la !== 'number' || typeof hop.lo !== 'number') return hop;
          const center = await cityCenter(hop.c, { la: hop.la, lo: hop.lo });
          return center ? { ...hop, la: center.la, lo: center.lo } : hop;
        }),
      ),
    })),
  );
  return placed.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** People my luck has reached so far (every delivery along chains I sent or relayed into). */
export async function myEcho(): Promise<number> {
  await myUserId();
  const { data, error } = await supabase.rpc('my_echo');
  if (error) throw error;
  return (data as number) ?? 0;
}

/** Letters sent anywhere in the last 24 hours. */
export async function luckToday(): Promise<number> {
  const { data, error } = await supabase.rpc('luck_today');
  if (error) throw error;
  return (data as number) ?? 0;
}

export async function savePushToken(token: string, lang: string) {
  await myUserId();
  const { error } = await supabase.rpc('set_push_token', { p_token: token, p_lang: lang });
  if (error) throw error;
}
