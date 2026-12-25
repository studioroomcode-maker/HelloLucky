import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asciiBytes, asciiJson, backupMagic, entryHeader, readEntries } from '../src/backupFormat.ts';
import { fixture } from './helpers/journalFs.mts';
import { validateBackupJournal, portable, photoName } from '../src/backupValidation.ts';

test('R1 HLB1 cut exactly after the data entry must not validate', () => {
  const journal = asciiBytes(asciiJson(fixture()));
  const buf = Buffer.concat([backupMagic(), entryHeader('data.json', journal.length), journal]);
  let cursor = 0;
  assert.throws(() => [...readEntries((n) => buf.subarray(cursor, (cursor += n)))]);
});

test('reject missing schema, duplicate ids, bad coordinates, dates and colliding names', () => {
  const base = fixture(),
    f = base.finds[0];
  for (const item of [
    {},
    { ...base, version: 2 },
    { ...base, finds: [f, f] },
    ...[
      { latitude: 91, longitude: 0 },
      { latitude: 1 },
      { createdAt: 'invalid' },
      { cloverUri: f.photoUri },
      { cloverBox: { x: -1, y: 1, width: 0, height: 2 } },
      { note: 1 },
      { photoUri: '../a.jpg' },
    ].map((p) => ({ ...base, finds: [{ ...f, ...p }] })),
  ])
    assert.throws(() => validateBackupJournal(JSON.stringify(item)));
  assert.equal(validateBackupJournal(JSON.stringify({ ...base, finds: [] })).files.size, 0);
  assert.equal(photoName('file:///old/ios/Documents/finds/id-clover.jpg'), 'id-clover.jpg');
});
test('portable export drops session, absolute paths, public consent and account links', () => {
  const data = fixture();
  const out = portable(
    JSON.stringify({
      ...data,
      settings: { mapRules: 3, autoPublish: true, token: 'fake' },
      finds: [{ ...data.finds[0], sharedId: 'fake' }],
    }),
  );
  assert.doesNotMatch(JSON.stringify(out), /fake|file:|mapRules|autoPublish/);
  assert.equal(out.finds[0].note, '행운 🍀');
});
test('missing crop, duplicate names, traversal and declared lengths are refused', () => {
  const raw = fixture();
  const data = asciiBytes(asciiJson({ ...raw, finds: [{ ...raw.finds[0], cloverUri: 'crop.jpg' }] }));
  for (const tail of [
    [],
    [entryHeader('data.json', 1)],
    [entryHeader('../a', 1)],
    [entryHeader('finds/crop.jpg', 0xffffffff)],
  ]) {
    const file = Buffer.concat([
      backupMagic(),
      entryHeader('data.json', data.length),
      data,
      entryHeader('finds/a.jpg', 1),
      Buffer.of(1),
      ...tail,
    ]);
    let offset = 0;
    assert.throws(() => [...readEntries((n) => file.subarray(offset, (offset += n)))]);
  }
});
