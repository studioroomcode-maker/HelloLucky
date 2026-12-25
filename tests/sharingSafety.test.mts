import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFakeSharing } from './helpers/fakeSharing.mts';

const owner = 'test-owner-a';
const otherOwner = 'test-owner-b';
const pinId = '00000000-0000-4000-8000-000000000001';
const hiddenPinId = '00000000-0000-4000-8000-000000000002';
const noPhotoPinId = '00000000-0000-4000-8000-000000000003';
const otherPinId = '00000000-0000-4000-8000-000000000004';
const mixedPinId = '00000000-0000-4000-8000-000000000009';
const pinPath = `${owner}/${pinId}.jpg`;
const hiddenPinPath = `${owner}/${hiddenPinId}.jpg`;
const otherPinPath = `${otherOwner}/${otherPinId}.jpg`;

test('R5 · removing all map pins preserves letter, relay, report and unclassified photos', async () => {
  const protectedObjects: [string, string][] = [
    [`${owner}/00000000-0000-4000-8000-000000000005.jpg`, 'letter-original'],
    [`${owner}/00000000-0000-4000-8000-000000000006.jpg`, 'photo referenced by two relayed letters'],
    [`${owner}/00000000-0000-4000-8000-000000000007.jpg`, 'photo retained for report review'],
    [`${owner}/00000000-0000-4000-8000-000000000008.jpg`, 'unclassified legacy object'],
    [`${owner}/${mixedPinId}.jpg`, 'shared by a pin and a letter'],
    [otherPinPath, 'other owner’s pin photo'],
  ];
  const olderPins = Array.from({ length: 101 }, (_, index) => ({
    id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    user_id: owner,
    has_photo: true,
  }));
  const oldPinPhotos: [string, string][] = olderPins.map(({ id }) => [`${owner}/${id}.jpg`, 'older pin photo']);
  const pinOnlyObjects: [string, string][] = [[pinPath, 'pin photo'], [hiddenPinPath, 'hidden pin photo'], ...oldPinPhotos];
  const fake = createFakeSharing({
    owner,
    pins: [
      { id: pinId, user_id: owner, has_photo: true },
      { id: hiddenPinId, user_id: owner, has_photo: true, hidden: true },
      { id: noPhotoPinId, user_id: owner, has_photo: false },
      { id: mixedPinId, user_id: owner, has_photo: true },
      { id: otherPinId, user_id: otherOwner, has_photo: true },
      ...olderPins,
    ],
    objects: [...pinOnlyObjects, ...protectedObjects],
    protectedPaths: protectedObjects.map(([path]) => path),
  });

  const { sharing } = fake.restart();
  // The server still has pins from an older journal, even when the current journal is empty.
  await sharing.unshareAll([]);

  assert.deepEqual([...fake.pins.keys()], [otherPinId]);
  assert.deepEqual([...fake.objects], protectedObjects, 'all protected photos should retain their original contents');
  const storageRequests = fake.requests.filter(({ operation }) => operation === 'storage.remove');
  assert.deepEqual(storageRequests.map(({ targets }) => targets?.length), [100, 3]);
  assert.deepEqual(storageRequests.flatMap(({ targets }) => targets ?? []), pinOnlyObjects.map(([path]) => path));
});

test('R5 · retrying a partially processed withdrawal preserves pins published after its receipt', async () => {
  const fake = createFakeSharing({
    owner,
    pins: [{ id: pinId, user_id: owner, has_photo: true }],
    objects: [[pinPath, 'original pin photo']],
  });
  const { sharing } = fake.restart();
  const operation = '00000000-0000-4000-8000-000000000010';
  fake.beforeRequest(({ operation: name }) => {
    if (name === 'storage.remove') throw new Error('injected storage failure');
  });
  await assert.rejects(sharing.withdrawMapPins(owner, operation), /injected storage failure/);
  assert.equal(fake.pins.has(pinId), false);
  assert.equal(fake.objects.has(pinPath), true);

  fake.beforeRequest(undefined);
  fake.pins.set(hiddenPinId, { id: hiddenPinId, user_id: owner, has_photo: true, hidden: false });
  fake.objects.set(hiddenPinPath, 'new pin photo');
  await sharing.withdrawMapPins(owner, operation);
  await sharing.withdrawMapPins(owner, operation);

  assert.deepEqual([...fake.pins.keys()], [hiddenPinId]);
  assert.deepEqual([...fake.objects], [[hiddenPinPath, 'new pin photo']]);
});

test('R6 · deleting the last find offline survives restart and restore, then withdraws once as its owner', async () => {
  const find = {
    id: 'last-find',
    photoUri: 'file:///doc/finds/last-find.jpg',
    createdAt: '2026-12-01T00:00:00Z',
    aiDetected: true,
    sharedId: pinId,
    note: '',
  };
  const fake = createFakeSharing({
    owner,
    finds: [find],
    pins: [
      { id: pinId, user_id: owner, has_photo: true },
      { id: otherPinId, user_id: otherOwner, has_photo: true },
    ],
    objects: [[pinPath, 'owner pin photo'], [otherPinPath, 'other owner’s pin photo']],
  });

  const beforeRestart = fake.restart();
  await beforeRestart.journal.loadStore();
  const lastFind = beforeRestart.journal.getFind(find.id);
  assert.ok(lastFind);

  fake.setOnline(false);
  // Follow the detail screen's deletion order. A failed remote request may leave local deletion pending on the map.
  await beforeRestart.sharing.unshareFind(lastFind).catch(() => {});
  await beforeRestart.journal.deleteFind(lastFind.id);
  assert.ok(fake.pins.has(pinId), 'an offline delete cannot clear the remote pin yet');

  const afterRestart = fake.restart();
  await afterRestart.journal.loadStore();
  assert.deepEqual(afterRestart.journal.journalSnapshot().finds, []);
  const restored = { ...find, id: 'restored-find', photoUri: `${fake.photosPath}restored.jpg`, sharedId: undefined };
  await afterRestart.journal.replaceJournal(
    JSON.stringify({ version: 1, finds: [restored], settings: {} }),
    fake.stagePhoto('restored.jpg'),
  );
  assert.deepEqual(afterRestart.journal.journalSnapshot().finds.map(({ id }) => id), [restored.id]);

  // Step 05 adds the startup/reconnect retry entry point. The baseline still exercises the full scenario.
  fake.useUser(otherOwner);
  fake.setOnline(true);
  await afterRestart.sharing.retryShareQueue?.();
  assert.deepEqual([...fake.pins.keys()], [pinId, otherPinId], 'a different account cannot withdraw the pending pin');

  fake.useUser(owner);
  await afterRestart.sharing.retryShareQueue?.();
  await afterRestart.sharing.retryShareQueue?.();

  assert.deepEqual([...fake.pins.keys()], [otherPinId], 'the original owner’s queued withdrawal must survive restart and restore');
  assert.deepEqual([...fake.objects], [[otherPinPath, 'other owner’s pin photo']]);
  assert.deepEqual(fake.requests.filter(({ operation, online }) => operation === 'withdraw_map_pins' && online)
    .map(({ uid }) => uid), [owner], 'only the original owner should withdraw the pin, once');
  assert.equal(fake.requests.some(({ operation }) => operation === 'auth.signInAnonymously'), false);
});
