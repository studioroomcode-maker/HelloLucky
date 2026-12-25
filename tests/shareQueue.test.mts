import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSharing } from './helpers/fakeSharing.mts';
const owner = 'user';
const record = {
  id: 'new',
  photoUri: 'file:///doc/finds/new.jpg',
  aiDetected: true,
  latitude: 30.15,
  longitude: 116.4,
  createdAt: '2026-12-20T00:00:00Z',
  note: '',
};
async function setup() {
  const fake = createFakeSharing({ owner, pins: [], objects: [], finds: [record] });
  const { sharing, journal } = fake.restart();
  await journal.loadStore();
  await journal.updateSettings({ mapRules: journal.MAP_RULES });
  return { fake, sharing, journal };
}
test('only one post for a double tap and cancellation of late success', async () => {
  const { fake, sharing, journal } = await setup();
  let release!: () => void, arrived!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const ready = new Promise<void>((r) => {
    arrived = r;
  });
  fake.beforeRequest(async (r) => {
    if (r.operation === 'publish_map_pin') {
      arrived();
      await gate;
    }
  });
  const posted = sharing.shareFind(record);
  await assert.rejects(sharing.shareFind(record));
  await ready;
  const withdrawal = sharing.unshareFind(record);
  while (!(await sharing.pendingShares())) await new Promise((r) => setTimeout(r, 1));
  release();
  await assert.rejects(posted);
  assert.equal(await withdrawal, true);
  assert.equal(fake.pins.size, 0);
  assert.equal(journal.getFind('new')?.sharedId, undefined);
});
test('all withdrawal blocks publication until retry and isolates accounts', async () => {
  const { fake, sharing } = await setup();
  fake.setOnline(false);
  assert.equal(await sharing.unshareAll([]), false);
  fake.setOnline(true);
  await assert.rejects(sharing.shareFind(record));
  fake.useUser('other');
  assert.equal(await sharing.pendingShares(), 0);
  fake.useUser(owner);
  await Promise.all([sharing.retryShareQueue(), sharing.retryShareQueue()]);
  assert.equal(await sharing.pendingShares(), 0);
  await sharing.shareFind(record);
  assert.equal(fake.pins.size, 1);
});
test('unknown withdrawal never reports success and does not sign up', async () => {
  const fake = createFakeSharing({ owner, pins: [], objects: [], finds: [{ ...record, sharedId: 'missing' }] });
  const { sharing, journal } = fake.restart();
  await journal.loadStore();
  assert.equal(await sharing.unshareFind(record), false);
  assert.equal(journal.getFind(record.id)?.sharedId, 'missing');
  assert.equal(await sharing.pendingShares(), 1);
  fake.useUser('');
  await assert.rejects(sharing.unshareFind(record));
  assert.equal(
    fake.requests.some((r) => r.operation.includes('signIn')),
    false,
  );
});

test('a manual retry cannot acknowledge a different account or a missing session', async () => {
  const { fake, sharing } = await setup();
  fake.setOnline(false);
  assert.equal(await sharing.unshareAll([]), false);
  const displayed = await sharing.pendingShareStatus();
  assert.deepEqual(displayed, { owner, count: 1 });
  fake.setOnline(true);
  fake.useUser('');
  await assert.rejects(sharing.retryPendingShares(displayed.owner), /Account changed/);
  fake.useUser('other');
  await assert.rejects(sharing.retryPendingShares(displayed.owner), /Account changed/);
  assert.equal(await sharing.pendingShares(), 0);
  fake.useUser(owner);
  fake.beforeRequest(r => {
    if (r.operation === 'withdraw_map_pins') fake.useUser('other');
  });
  await assert.rejects(sharing.retryPendingShares(displayed.owner), /Account changed/);
  fake.beforeRequest(undefined);
  fake.useUser(owner);
  assert.equal(await sharing.pendingShares(), 1);
  assert.deepEqual(await sharing.retryPendingShares(owner), {owner, count:0});
});
