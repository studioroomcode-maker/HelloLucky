/**
 * On-device journal of four-leaf finds. Everything lives in the app's
 * document directory with generation-specific photos, verified snapshots and one serialized writer.
 */
import { useSyncExternalStore } from 'react';
import * as FileSystem from 'expo-file-system/legacy';

import type { FractionBox } from './detector/tiles';
import { durable, isUniqueName, serial, unique } from './durable';
import { portable, photoName, validateBackupJournal } from '../backupValidation';

export type Find = {
  id: string;
  createdAt: string;
  /** Absolute file:// URI of the photo inside the app sandbox. */
  photoUri: string;
  /** Square close-up of the clover cut around the AI box (src/services/cloverCrop.ts); absent without a box. */
  cloverUri?: string;
  /** Where the clover is in the upright photo (fractions) and that photo's width / height; drawn on the detail photo. */
  cloverBox?: FractionBox;
  photoAspect?: number;
  latitude?: number;
  longitude?: number;
  place?: string;
  /** Local place label. New letters omit location. */
  city?: string;
  note: string;
  /** True when the on-device AI had a stable lock at capture time. */
  aiDetected: boolean;
  privateOnly?: boolean;
  /** Row id on the shared map while this find is shared. */
  sharedId?: string;
  sharedOwner?: string;
  locationConfirmed?: boolean;
  /** Random seed for the fortune-cookie line (src/fortune.ts), fixed at capture. */
  fortune?: number;
  /** Set once this find's luck went out, to a friend or a stranger: each find sends once. */
  luckSent?: boolean;
};

export type Settings = {
  onboarded: boolean;
  saveLocation: boolean;
  /** Version 4 separates the Lucky Map notice from the auto-publish choice. */
  mapRules: number;
  autoPublish?: boolean;
  events?: Record<string, true>;
  pendingThanks?: Record<
    string,
    {
      owner: string;
      letter: string;
      message_key: number;
      card_key: number;
      thanks_key: number;
      thanks_city: string | null;
    }
  >;
  journeyOwners?: Record<string, string>;
  /** Lucky Map pins hidden after reporting them, and people whose pins are hidden (map ⋯ menu). */
  hiddenPins: string[];
  blockedUsers: string[];
  /** Times the user sent luck (share sheet completed); feeds the courier badge. */
  sentLuck: number;
  /** Lucky letters opened from strangers; feeds the recv* badges. */
  receivedLuck: number;
  /** Letters passed on, thank-you stickers received / sent, and letters of mine that came home (badges). */
  relayed: number;
  thanksGot: number;
  thanksGiven: number;
  homecomings: number;
  /** Day (dayStamp) the "on this day" memory was closed, and the day the special-day shower last ran. */
  memoryClosed: string;
  rainShown: string;
  /** Badges already celebrated, so each pops up once. */
  seenBadges: string[];
  /** Appearance; the app is designed light-first. */
  theme: 'light' | 'dark' | 'system';
  /** Name id letters are sent under (src/nicknames.ts; -1 until first needed). */
  nickname: number;
  /** Journeys I started (chain id) → the find they were sent from, for the photo on the journey card. */
  journeyFinds: Record<string, string>;
};

type Data = { version: 1; finds: Find[]; settings: Settings };
type Snapshot = { generation: string; data: Data; retired?: string[]; mirror?: true };
type Saved = { revision: number; value: Snapshot };

const ROOT = FileSystem.documentDirectory ?? '';
const DATA_FILE = `${ROOT}hellolucky.json`;
const LEGACY_FILES = [DATA_FILE, DATA_FILE + '.tmp'];
const MIGRATED = ROOT + 'journal.migrated';
const RESTORE_PREFIX = 'journal.restore-';
const RESTORE_SUFFIX = '.preparing';
const preparationFile = (g: string) => ROOT + RESTORE_PREFIX + g + RESTORE_SUFFIX;
let migrated = false;
const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  saveLocation: true,
  mapRules: 0,
  hiddenPins: [],
  blockedUsers: [],
  sentLuck: 0,
  receivedLuck: 0,
  relayed: 0,
  thanksGot: 0,
  thanksGiven: 0,
  homecomings: 0,
  memoryClosed: '',
  rainShown: '',
  seenBadges: [],
  theme: 'light',
  nickname: -1,
  journeyFinds: {},
};

let data: Data = { version: 1, finds: [], settings: DEFAULT_SETTINGS };
let loaded = false;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const MAP_RULES = 4;
const photos = (g: string) => (g === 'legacy' ? ROOT + 'finds/' : ROOT + 'journals/' + g + '/finds/');
let revision = 0;
let generation = 'legacy';
let recovery = false;
let missing: string[] = [];
const write = serial();
const leases = new Map<string, number>();
const garbage = new Set<string>();
const pendingRetirements = new Set<string>();
const findPaths = (finds: Find[]) => finds.flatMap((f) => f.cloverUri ? [f.photoUri, f.cloverUri] : [f.photoUri]);
const snapshots = durable<Snapshot>('journal', (raw) => {
  const { generation: g, data: record, retired, mirror } = JSON.parse(raw);
  if (typeof g !== 'string' || !/^[-a-z0-9]+$/.test(g)) throw Error('Invalid generation');
  if (
    (mirror !== undefined && (mirror !== true || retired === undefined)) ||
    (retired !== undefined && (
      !Array.isArray(retired) ||
      retired.some((path) => typeof path !== 'string' ||
        !/^(?:journals\/[-a-z0-9]+\/)?finds\/[\w-]{1,128}\.jpg$/.test(path))
    ))
  ) throw Error('Invalid retired photos');
  return { generation: g, data: parseData(JSON.stringify(record), g), retired, mirror };
});

export function parseData(raw: string, g = 'legacy'): Data {
  const { journal } = validateBackupJournal(raw);
  const settings = { ...DEFAULT_SETTINGS, ...journal.settings };
  if (settings.mapRules !== MAP_RULES || !settings.saveLocation) settings.autoPublish = false;
  const sent = new Set(Object.values(settings.journeyFinds));
  return {
    version: 1,
    settings,
    finds: journal.finds.map((f) => ({
      ...f,
      photoUri: photos(g) + photoName(f.photoUri),
      cloverUri: f.cloverUri ? photos(g) + photoName(f.cloverUri) : undefined,
      luckSent: f.luckSent || sent.has(f.id) || undefined,
    })),
  };
}
function apply(record: Saved) {
  revision = record.revision;
  generation = record.value.generation;
  data = record.value.data;
}
async function cleanAbandonedPreparation(g: string, retained: Set<string>) {
  const marker = preparationFile(g);
  const info = await FileSystem.getInfoAsync(marker);
  if (!info.exists || info.isDirectory) return;
  const names: unknown = JSON.parse(await FileSystem.readAsStringAsync(marker));
  if (!Array.isArray(names) || !names.every((name) => typeof name === 'string' && photoName(name) === name)) return;
  const dir = photos(g);
  if (retained.has(g)) {
    await FileSystem.deleteAsync(marker, { idempotent: true });
    return;
  }
  if ([...leases.keys()].some((path) => path.startsWith(dir))) return;
  const photoDir = await FileSystem.getInfoAsync(dir);
  if (photoDir.exists && photoDir.isDirectory) {
    for (const name of names) {
      const path = dir + name;
      const photo = await FileSystem.getInfoAsync(path);
      if (photo.exists && !photo.isDirectory) await FileSystem.deleteAsync(path, { idempotent: true });
    }
    if (!(await FileSystem.readDirectoryAsync(dir)).length) await FileSystem.deleteAsync(dir, { idempotent: true });
  }
  const parent = ROOT + 'journals/' + g + '/';
  const folder = await FileSystem.getInfoAsync(parent);
  if (folder.exists && folder.isDirectory && !(await FileSystem.readDirectoryAsync(parent)).length)
    await FileSystem.deleteAsync(parent, { idempotent: true });
  await FileSystem.deleteAsync(marker, { idempotent: true });
}
async function cleanAbandonedWrites(saved: Saved[]) {
  const retained = new Set([generation, ...saved.map(({ value }) => value.generation)]);
  const entries = await FileSystem.readDirectoryAsync(ROOT);
  await snapshots.cleanTemps(entries);
  for (const entry of entries) {
    if (!entry.startsWith(RESTORE_PREFIX) || !entry.endsWith(RESTORE_SUFFIX)) continue;
    const g = entry.slice(RESTORE_PREFIX.length, -RESTORE_SUFFIX.length);
    if (isUniqueName(g)) await cleanAbandonedPreparation(g, retained).catch(() => {});
  }
}
async function initialize() {
  if (loaded && !recovery) return;
  try {
    const { valid, damaged } = await snapshots.inspect();
    const [saved] = valid;
    let canClean = !damaged;
    migrated = (await FileSystem.getInfoAsync(MIGRATED)).exists;
    if (migrated) {
      // A reinstalled older app may have written a separate, conflicting journal.
      if (!saved) throw Error('Missing migrated journal');
      for (const file of LEGACY_FILES)
        if ((await FileSystem.getInfoAsync(file)).exists) throw Error('Conflicting legacy journal');
    }
    if (saved) await finishDestructive(saved);
    else {
      let damaged = false,
        valid = false;
      for (const file of LEGACY_FILES)
        if ((await FileSystem.getInfoAsync(file + '.previous')).exists) throw Error('Incomplete journal migration');
      for (const file of LEGACY_FILES) {
        if (!(await FileSystem.getInfoAsync(file)).exists) continue;
        const raw = await FileSystem.readAsStringAsync(file);
        try {
          data = parseData(raw);
          valid = true;
          break;
        } catch {
          damaged = true;
        }
      }
      if ((damaged && !valid) || revision > 0) throw Error('No valid journal');
      canClean &&= !damaged;
    }
    missing = [];
    for (const f of data.finds) {
      if (
        !(await FileSystem.getInfoAsync(f.photoUri)).exists ||
        (f.cloverUri && !(await FileSystem.getInfoAsync(f.cloverUri)).exists)
      )
        missing.push(f.id);
    }
    if (canClean && !missing.length) await cleanAbandonedWrites(valid).catch(() => {});
    recovery = false;
  } catch {
    recovery = true;
  }
  loaded = true;
  emit();
}
export const loadStore = () => write(initialize);
export const isStoreLoaded = () => loaded;
export const useFinds = () => useSyncExternalStore(subscribe, () => data.finds);
export const useSettings = () => useSyncExternalStore(subscribe, () => data.settings);
export const useStoreLoaded = () => useSyncExternalStore(subscribe, () => loaded);
export const useRecovery = () => useSyncExternalStore(subscribe, () => recovery);
export const useMissingPhotos = () => useSyncExternalStore(subscribe, () => missing);
export const getSettings = () => data.settings;
export const getFind = (id: string) => data.finds.find((f) => f.id === id);
export const journalSnapshot = () => data;
export const journalGeneration = () => generation;
export const journalRevision = () => revision;
async function ready() {
  if (!loaded) await initialize();
  if (recovery) throw Error('Read-only recovery');
}
async function migrateBeforeWrite() {
  if (migrated) return;
  // Both slots must reopen before retiring either old name. Until the marker
  // exists a restart can repeat this step without applying the requested edit.
  for (let i = 0; i < 2; i++) {
    const baseline = await snapshots.write(revision + 1, { generation, data });
    revision = baseline.revision;
  }
  for (const file of LEGACY_FILES) {
    if (!(await FileSystem.getInfoAsync(file)).exists) continue;
    const to = file + '.previous';
    if ((await FileSystem.getInfoAsync(to)).exists) throw Error('Conflicting legacy journal');
    await FileSystem.moveAsync({ from: file, to });
  }
  await FileSystem.writeAsStringAsync(MIGRATED, '1');
  migrated = true;
}
async function finishDestructive(record: Saved) {
  const { mirror, ...complete } = record.value;
  // The first slot can be visible after a crash. Mirror it before exposing its contents or unlinking photos.
  if (mirror) record = await snapshots.write(record.revision + 1, complete);
  apply(record);
  if (complete.retired) {
    for (const path of LEGACY_FILES) await FileSystem.deleteAsync(path + '.previous', { idempotent: true });
    const live = new Set(findPaths(complete.data.finds));
    for (const relative of complete.retired) {
      const path = ROOT + relative;
      if (!live.has(path)) {
        pendingRetirements.add(relative);
        garbage.add(path);
      }
    }
    await clean();
  }
}
async function commit(next: Data, g = generation, retire?: Find[]) {
  await migrateBeforeWrite();
  const pending = retire
    ? [...new Set([...pendingRetirements, ...findPaths(retire).map((path) => path.slice(ROOT.length))])]
    : [...pendingRetirements];
  const value: Snapshot = {
    generation: g,
    data: next,
    retired: retire || pending.length ? pending : undefined,
    mirror: retire ? true : undefined,
  };
  const result = await snapshots.write(revision + 1, value).catch(async (error) => {
    // A failed verification after rename may leave a complete new slot. Stop
    // writes if its status cannot be established without reopening the disk.
    try {
      const current = await snapshots.open();
      if (current?.revision === revision + 1) return current;
    } catch {
      recovery = true;
      emit();
    }
    throw error;
  });
  try {
    if (retire) await finishDestructive(result);
    else apply(result);
  } catch {
    recovery = true;
    emit();
    throw Error('Journal needs recovery');
  }
  emit();
}
export function mutateJournal(label: string, change: (current: Data) => Data, expected?: string) {
  return write(async () => {
    await ready();
    if (expected !== undefined && expected !== generation) throw Error('Expired ' + label);
    const next = change(data);
    if (next !== data) await commit(next);
  });
}
async function copyCapture(from: string, to: string) {
  const source = await FileSystem.getInfoAsync(from);
  if (!source.exists || source.isDirectory || !(source.size > 0)) throw Error('Missing capture');
  await FileSystem.copyAsync({ from, to });
  const copy = await FileSystem.getInfoAsync(to);
  if (!copy.exists || copy.isDirectory || copy.size !== source.size) throw Error('Incomplete photo copy');
}

export function addFind(
  input: Omit<Find, 'id' | 'createdAt' | 'photoUri' | 'cloverUri' | 'note'> & {
    tempPhotoUri: string;
    tempCloverUri?: string;
  },
  expected?: string,
) {
  return write(async () => {
    await ready();
    if (expected !== undefined && expected !== generation) throw Error('Stale capture');
    const id = unique(),
      dir = photos(generation);
    const { tempPhotoUri, tempCloverUri, ...rest } = input;
    if (!data.settings.saveLocation) {
      delete rest.latitude;
      delete rest.longitude;
      delete rest.locationConfirmed;
    }
    const photoUri = dir + id + '.jpg',
      cloverUri = tempCloverUri ? dir + id + '-clover.jpg' : undefined;
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    const outputs = cloverUri ? [photoUri, cloverUri] : [photoUri];
    for (const path of outputs) {
      if ((await FileSystem.getInfoAsync(path)).exists) throw Error('Photo already exists');
    }
    const find: Find = {
      ...rest,
      id,
      photoUri,
      cloverUri,
      note: '',
      createdAt: new Date().toISOString(),
      fortune: Math.floor(Math.random() * 1e6),
    };
    try {
      await copyCapture(tempPhotoUri, photoUri);
      if (tempCloverUri && cloverUri) await copyCapture(tempCloverUri, cloverUri);
      await commit({ ...data, finds: [find, ...data.finds] });
    } catch (error) {
      // Keep these copies if the commit may already refer to them.
      if (!recovery && !getFind(id)) {
        outputs.forEach((path) => garbage.add(path));
        await clean();
      }
      throw error;
    }
    return find;
  });
}
export function updateFind(
  id: string,
  patch: Partial<Pick<Find, 'note' | 'place' | 'city' | 'sharedId' | 'sharedOwner' | 'luckSent'>>,
  g = generation,
) {
  return mutateJournal('find', (d) => ({ ...d, finds: d.finds.map((f) => (f.id === id ? { ...f, ...patch } : f)) }), g);
}
async function clean() {
  for (const path of garbage)
    if (!leases.has(path)) {
      try {
        await FileSystem.deleteAsync(path, { idempotent: true });
        garbage.delete(path);
        pendingRetirements.delete(path.slice(ROOT.length));
      } catch {
        /* retry on next cleanup */
      }
    }
}
export function leaseJournal() {
  return write(async () => {
    await ready();
    const journal = data;
    const paths = findPaths(journal.finds);
    for (const path of paths) leases.set(path, (leases.get(path) ?? 0) + 1);
    let closed = false;
    return {
      journal,
      paths,
      revision,
      release: () =>
        write(async () => {
          if (closed) return;
          closed = true;
          for (const p of paths) {
            const n = leases.get(p)! - 1;
            if (n) leases.set(p, n);
            else leases.delete(p);
          }
          await clean();
        }),
    };
  });
}
async function remove(ids: Set<string>, g: string) {
  return write(async () => {
    await ready();
    if (g !== generation) throw Error('Expired deletion');
    const gone = data.finds.filter((f) => ids.has(f.id));
    if (!gone.length) return;
    const links = Object.fromEntries(Object.entries(data.settings.journeyFinds).filter(([, id]) => !ids.has(id)));
    await commit(
      { ...data, finds: data.finds.filter((f) => !ids.has(f.id)), settings: { ...data.settings, journeyFinds: links } },
      generation,
      gone,
    );
  });
}
export const deleteFind = (id: string, g = generation) => remove(new Set([id]), g);
export const deleteAllFinds = (list = data.finds, g = generation) => remove(new Set(list.map((f) => f.id)), g);

export function updateSettings(patch: Partial<Settings>) {
  return mutateJournal('settings', (d) => {
    const settings = { ...d.settings, ...patch };
    for (const k of ['seenBadges', 'hiddenPins', 'blockedUsers'] as const)
      if (patch[k]) settings[k] = Array.from(new Set([...d.settings[k], ...patch[k]]));
    if (patch.journeyFinds) settings.journeyFinds = { ...d.settings.journeyFinds, ...patch.journeyFinds };
    return { ...d, settings };
  });
}
export type Counter = 'sentLuck' | 'receivedLuck' | 'relayed' | 'thanksGot' | 'thanksGiven' | 'homecomings';
export function bumpCounters(add: Partial<Record<Counter, number>>) {
  return mutateJournal('counters', (d) => {
    const settings = { ...d.settings };
    for (const [k, n] of Object.entries(add) as [Counter, number][]) settings[k] += n;
    return { ...d, settings };
  });
}
export function replaceJournal(raw: string, stagedDir: string, expected = revision) {
  return write(async () => {
    await ready();
    if (revision !== expected) throw Error('Journal changed during restore');
    const g = unique(),
      dir = photos(g);
    const next = parseData(JSON.stringify(portable(raw)), g);
    // The current install keeps its privacy preferences, account and acknowledged events.
    const { saveLocation, hiddenPins, blockedUsers, nickname, events, pendingThanks } = data.settings;
    next.settings = {
      ...next.settings,
      saveLocation,
      hiddenPins,
      blockedUsers,
      nickname,
      events,
      pendingThanks,
      mapRules: 0,
      autoPublish: false,
      journeyFinds: {},
      journeyOwners: {},
    };
    const old = data.finds;
    const parent = ROOT + 'journals/' + g + '/';
    const marker = preparationFile(g);
    if ((await FileSystem.getInfoAsync(parent)).exists || (await FileSystem.getInfoAsync(marker)).exists || generation === g)
      throw Error('Duplicate journal');
    try {
      const names = JSON.stringify(findPaths(next.finds).map(photoName));
      await FileSystem.writeAsStringAsync(marker, names);
      if ((await FileSystem.readAsStringAsync(marker)) !== names) throw Error('Incomplete preparation marker');
      await FileSystem.makeDirectoryAsync(parent, { intermediates: true });
      await FileSystem.moveAsync({ from: stagedDir, to: dir });
      for (const f of next.finds)
        for (const uri of [f.photoUri, f.cloverUri])
          if (uri && !(await FileSystem.getInfoAsync(uri)).exists) throw Error('Missing staged photo');
      await commit(next, g, old);
    } catch (error) {
      // Keep the marker and photos for recovery if the new generation may already be committed.
      if (!recovery && generation !== g) {
        await FileSystem.deleteAsync(parent, { idempotent: true })
          .then(() => FileSystem.deleteAsync(marker, { idempotent: true })).catch(() => {});
      }
      throw error;
    }
    await FileSystem.deleteAsync(marker, { idempotent: true }).catch(() => {});
    missing = [];
  });
}
