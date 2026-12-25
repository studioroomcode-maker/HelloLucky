import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device, fixture, photo } from './helpers/journalFs.mts';

test('R2 interrupted photo move keeps the entire previous generation', async () => {
  const env = device(),
    store = env.store();
  await store.loadStore();
  env.disk.set('file:///stage/b.jpg', 'next');
  env.interrupt((op) => {
    if (op === 'move') throw Error('stopped');
  });
  await assert.rejects(store.replaceJournal(JSON.stringify(fixture('b')), 'file:///stage/'));
  env.interrupt();
  const next = env.store();
  await next.loadStore();
  assert.equal(env.disk.get(next.getFind('a').photoUri), 'old');
});
test('R3 corrupt main recovers valid temp, double corruption blocks writes', async () => {
  const env = device();
  env.disk.set(env.main, '{');
  env.disk.set(env.main + '.tmp', JSON.stringify(fixture()));
  const store = env.store();
  await store.loadStore();
  assert.equal(store.getFind('a')?.photoUri, photo);
  const bad = device();
  bad.disk.set(bad.main, '{}');
  bad.disk.set(bad.main + '.tmp', '{');
  const readOnly = bad.store();
  await readOnly.loadStore();
  await assert.rejects(readOnly.updateSettings({ onboarded: true }));
  assert.equal(bad.disk.get(bad.main), '{}');
});
test('R4 overlapping send writes preserve count, sent flag and journey on disk', async () => {
  const env = device(),
    s = env.store();
  await s.loadStore();
  await Promise.all([
    s.bumpCounters({ sentLuck: 1 }),
    s.updateFind('a', { luckSent: true }),
    s.updateSettings({ journeyFinds: { chain: 'a' } }),
  ]);
  const restart = env.store();
  await restart.loadStore();
  assert.deepEqual(
    [restart.getSettings().sentLuck, restart.getFind('a').luckSent, restart.getSettings().journeyFinds.chain],
    [1, true, 'a'],
  );
});
