import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSharing } from './helpers/fakeSharing.mts';
const record = {
  id: 'a',
  photoUri: 'file:///doc/finds/a.jpg',
  createdAt: '2026-11-30T00:00:00Z',
  aiDetected: true,
  latitude: -20.12345,
  longitude: 110.17777,
  locationConfirmed: true,
  note: 'private',
};
const setup = async (row = record) => {
  const fake = createFakeSharing({ owner: 'user', pins: [], objects: [], finds: [row] });
  const { sharing, journal, fresh } = fake.restart();
  await journal.loadStore();
  return { fake, sharing, journal, fresh };
};
test('no implicit map grants, no automatic repost on deep link or historical coordinates', async () => {
  for (const v of [0, 1, 2, 3, 4]) {
    const { fake, sharing, journal } = await setup();
    await journal.updateSettings({ mapRules: v });
    await assert.rejects(sharing.shareFind(record, true));
    if (v < 4) await assert.rejects(sharing.shareFind(record));
    assert.equal(fake.pins.size, 0);
  }
  for (const f of [
    { ...record, aiDetected: false },
    { ...record, privateOnly: true },
    { ...record, locationConfirmed: false },
    record,
  ]) {
    const { fake, sharing, journal, fresh } = await setup(f);
    await journal.updateSettings({ mapRules: 4, autoPublish: true, saveLocation: f !== record });
    fresh.registerCapture(f.id, journal.journalGeneration());
    await assert.rejects(sharing.shareFind(f, true));
    assert.equal(fake.pins.size, 0);
  }
});
test('manual once preserves precision and auto off, opt-in only once per capture', async () => {
  for (const auto of [false, true]) {
    const { fake, sharing, journal, fresh } = await setup();
    await journal.updateSettings({ mapRules: 4, autoPublish: auto });
    fresh.registerCapture(record.id, journal.journalGeneration());
    await sharing.shareFind(record, auto);
    assert.equal(fake.pins.size, 1);
    assert.equal(journal.getSettings().autoPublish, auto);
    assert.equal(fake.payloads.find((p) => p.name === 'publish_map_pin')?.p_latitude, record.latitude);
    await sharing.unshareAll([]);
    assert.equal(journal.getSettings().autoPublish, false);
    await assert.rejects(sharing.shareFind(record, true));
  }
});
test('relay sends neither raw nor fallback location, even if supplied', async () => {
  const { fake, sharing } = await setup();
  await sharing.sendLuckyLetter(1, 2, { city: 'secret', lat: -20.12345, lng: 110.17777 }, 'parent');
  const p = fake.payloads.find((r) => String(r.name).startsWith('send_lucky_letter'));
  assert.ok(p);
  assert.deepEqual([p.p_origin, p.p_lat, p.p_lng], [null, null, null]);
  assert.doesNotMatch(JSON.stringify(p), /secret|private|12345/);
});
