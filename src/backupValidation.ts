import type { Find, Settings } from './services/findsStore';

type Journal = { version: 1; finds: Find[]; settings: Partial<Settings> };
export const limits = { count: 20_000, photo: 32 * 1024 ** 2, metadata: 16 * 1024 ** 2, total: 2 ** 31 - 1 };

export function ensure(value: unknown): asserts value {
  if (!value) throw new Error('Invalid or incomplete journal');
}
const record = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a);
const finite = (x: unknown, min: number, max: number) =>
  typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
const id = (x: unknown) =>
  typeof x === 'string' && /^[\w-]{1,128}$/.test(x) && !['__proto__', 'constructor', 'prototype'].includes(x);

export function photoName(path: string) {
  ensure(typeof path === 'string' && !/[\\?#\x00-\x1f]/.test(path) && !/(^|\/)\.{1,2}(\/|$)|%2[ef]|%5c/i.test(path));
  const name = path.slice(path.lastIndexOf('/') + 1);
  ensure(/^[\w-]{1,128}\.jpg$/.test(name));
  ensure(path === name || path === 'finds/' + name || /^file:\/\/\/.*\/finds\/[\w-]+\.jpg$/.test(path));
  return name;
}

export function validateBackupJournal(raw: string) {
  const data: unknown = JSON.parse(raw);
  ensure(record(data) && data.version === 1 && Array.isArray(data.finds) && record(data.settings));
  ensure(data.finds.length <= limits.count);
  const files = new Set<string>(),
    ids = new Set<string>();
  for (const f of data.finds) {
    ensure(record(f) && id(f.id) && !ids.has(String(f.id)));
    ids.add(String(f.id));
    ensure(
      typeof f.createdAt === 'string' &&
        /^\d{4}-\d\d-\d\dT/.test(f.createdAt) &&
        Number.isFinite(Date.parse(f.createdAt)),
    );
    ensure(typeof f.note === 'string' && typeof f.aiDetected === 'boolean');
    for (const k of ['city', 'place', 'sharedId', 'sharedOwner'])
      ensure(f[k] === undefined || typeof f[k] === 'string');
    for (const k of ['luckSent', 'privateOnly']) ensure(f[k] === undefined || typeof f[k] === 'boolean');
    if (f.latitude !== undefined || f.longitude !== undefined)
      ensure(finite(f.latitude, -90, 90) && finite(f.longitude, -180, 180));
    if (f.photoAspect !== undefined) ensure(finite(f.photoAspect, 0.001, 1000));
    if (f.fortune !== undefined) ensure(Number.isSafeInteger(f.fortune) && Number(f.fortune) >= 0);
    if (f.cloverBox !== undefined) {
      const b = f.cloverBox;
      ensure(
        record(b) &&
          finite(b.x, 0, 1) &&
          finite(b.y, 0, 1) &&
          finite(b.width, Number.EPSILON, 1) &&
          finite(b.height, Number.EPSILON, 1),
      );
    }
    for (const uri of f.cloverUri === undefined ? [f.photoUri] : [f.photoUri, f.cloverUri]) {
      const name = photoName(uri as string);
      ensure(!files.has(name));
      files.add(name);
    }
  }
  const s = data.settings;
  for (const k of ['onboarded', 'saveLocation', 'autoPublish']) ensure(s[k] === undefined || typeof s[k] === 'boolean');
  for (const k of [
    'sentLuck',
    'receivedLuck',
    'relayed',
    'thanksGot',
    'thanksGiven',
    'homecomings',
    'mapRules',
    'nickname',
  ]) {
    if (s[k] !== undefined) ensure(Number.isSafeInteger(s[k]) && Number(s[k]) >= (k === 'nickname' ? -1 : 0));
  }
  for (const k of ['hiddenPins', 'blockedUsers', 'seenBadges']) {
    const v = s[k];
    if (v !== undefined) ensure(Array.isArray(v) && v.every((item) => typeof item === 'string'));
  }
  for (const k of ['rainShown', 'memoryClosed']) ensure(s[k] === undefined || typeof s[k] === 'string');
  if (s.theme !== undefined)
    ensure(['light', 'dark', 'system'].includes(String(s.theme)) && typeof s.theme === 'string');
  if (s.journeyFinds !== undefined)
    ensure(record(s.journeyFinds) && Object.entries(s.journeyFinds).every(([k, v]) => id(k) && id(v)));
  return { journal: data as Journal, files };
}

// Explicit portable fields. Device permissions, account links and remote queues are local.
export function portable(raw: string) {
  const {
    journal: { finds, settings: s },
  } = validateBackupJournal(raw);
  return {
    version: 1 as const,
    finds: finds.map((f) => ({
      id: f.id,
      createdAt: f.createdAt,
      photoUri: photoName(f.photoUri),
      cloverUri: f.cloverUri ? photoName(f.cloverUri) : undefined,
      cloverBox: f.cloverBox && {
        x: f.cloverBox.x,
        y: f.cloverBox.y,
        width: f.cloverBox.width,
        height: f.cloverBox.height,
      },
      photoAspect: f.photoAspect,
      latitude: f.latitude,
      longitude: f.longitude,
      place: f.place,
      city: f.city,
      note: f.note,
      aiDetected: f.aiDetected,
      fortune: f.fortune,
      luckSent: f.luckSent,
      privateOnly: f.privateOnly,
    })),
    settings: {
      onboarded: s.onboarded,
      theme: s.theme,
      seenBadges: s.seenBadges,
      sentLuck: s.sentLuck,
      receivedLuck: s.receivedLuck,
      relayed: s.relayed,
      thanksGiven: s.thanksGiven,
      thanksGot: s.thanksGot,
      homecomings: s.homecomings,
    },
  };
}
