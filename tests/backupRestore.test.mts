import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modules, fixture, device } from './helpers/journalFs.mts';
import { asciiBytes, asciiJson, entryHeader, backupMagic } from '../src/backupFormat.ts';
const archive = modules(device().native)('src/backupArchive');
const photo = Uint8Array.from([255, 216, 255, 217]);
async function build(n: number) {
  const parts: Uint8Array[] = [];
  const journal = {
    version: 1,
    settings: { mapRules: 3, autoPublish: true },
    finds: Array.from({ length: n }, (_, i) => fixture('f' + i).finds[0]),
  };
  await archive.pack(
    JSON.stringify(journal),
    journal.finds.map((f) => f.photoUri),
    async () => photo,
    (b: Uint8Array) => parts.push(b),
  );
  return Buffer.concat(parts);
}
function unpack(buf: Buffer, stage = async (_name: string, _b: Uint8Array) => {}) {
  let i = 0;
  return archive.unpack(buf.length, (n: number) => buf.subarray(i, (i += n)), stage);
}
test('HLB2 zero, one and hundreds of photos round trip with no public consent or tokens', async () => {
  for (const n of [0, 1, 305]) {
    const file = await build(n);
    assert.equal(file.subarray(0, 4).toString(), 'HLB2');
    const out = await unpack(file);
    assert.equal(out.count, n);
    assert.equal(out.photos, n);
    assert.doesNotMatch(out.raw, /auth|mapRules|autoPublish|file:/);
    if (n) assert.equal(JSON.parse(out.raw).finds[0].note, '행운 🍀');
  }
});
test('missing footer, extra bytes, changed photo, changed manifest, low space and decoder failure', async () => {
  const file = await build(1);
  for (const b of [file.subarray(0, -1), file.subarray(0, -80), Buffer.concat([file, Buffer.of(0)])])
    await assert.rejects(unpack(b));
  for (const at of [file.indexOf(photo), file.indexOf('manifest.json') + 18]) {
    const b = Buffer.from(file);
    b[at] ^= 1;
    await assert.rejects(unpack(b));
  }
  assert.throws(() => archive.space(500, 200));
  await assert.rejects(
    unpack(file, async () => {
      throw Error('decode failed');
    }),
  );
});
test('HLB1 ignores credentials and rejects orphan photos', async () => {
  const data = asciiBytes(asciiJson(fixture()));
  const buf = Buffer.concat([
    backupMagic(),
    entryHeader('data.json', data.length),
    data,
    entryHeader('auth.json', 1),
    Buffer.of(1),
    entryHeader('finds/a.jpg', 4),
    photo,
  ]);
  const info = await unpack(buf);
  assert.equal(info.legacy, true);
  assert.doesNotMatch(info.raw, /auth/);
  await assert.rejects(unpack(Buffer.concat([buf, entryHeader('finds/b.jpg', 4), photo])));
});
test('a change while reviewing prevents the new generation from switching', async () => {
  const env = device(),
    s = env.store();
  await s.loadStore();
  const rev = s.journalRevision();
  await s.updateFind('a', { note: 'changed' });
  await assert.rejects(s.replaceJournal(JSON.stringify(fixture('b')), 'file:///stage/', rev));
  assert.equal(s.getFind('a').note, 'changed');
});
