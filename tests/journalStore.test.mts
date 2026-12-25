import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device, fixture, photo } from './helpers/journalFs.mts';

test('first edit preserves the legacy bytes off the old reader path and prevents stale fallback', async () => {
  const env = device(), s = env.store();
  const legacy = env.disk.get(env.main);
  env.disk.set(env.main + '.tmp', 'partial');
  await s.loadStore();
  await s.updateFind('a', { note: 'new' });
  assert.equal(env.disk.has(env.main), false);
  assert.equal(env.disk.has(env.main + '.tmp'), false);
  assert.equal(env.disk.get(env.main + '.previous'), legacy);
  assert.equal(env.disk.get(env.main + '.tmp.previous'), 'partial');
  assert.equal(env.disk.get(photo), 'old');
  const fresh = env.store();
  await fresh.loadStore();
  assert.equal(fresh.getFind('a').note, 'new');
  await fresh.deleteFind('a');
  assert.equal(env.disk.has(env.main + '.previous'), false);
  assert.equal(env.disk.has(env.main + '.tmp.previous'), false);
  env.disk.delete('file:///doc/journal.0');
  env.disk.delete('file:///doc/journal.1');
  env.disk.set(env.main, legacy!);
  const bad = env.store();
  await bad.loadStore();
  assert.equal(bad.useRecovery(), true);
  assert.equal(bad.getFind('a'), undefined);
  await assert.rejects(bad.updateSettings({ onboarded: true }));
});

test('a downgrade cannot replace a migrated journal through the old path', async () => {
  const env = device(), s = env.store();
  await s.loadStore();
  await s.updateFind('a', { note: 'new' });
  const conflict = JSON.stringify(fixture('other'));
  env.disk.set(env.main, conflict);
  const next = env.store();
  await next.loadStore();
  assert.equal(next.useRecovery(), true);
  await assert.rejects(next.deleteAllFinds());
  assert.equal(env.disk.get(env.main), conflict);
  env.disk.delete(env.main);
  await next.loadStore();
  assert.equal(next.getFind('a').note, 'new');
});

test('interrupted migration reopens the original and retries the edit once', async () => {
  for (const step of ['first', 'second', 'archive', 'marker']) {
    const env = device(), s = env.store();
    await s.loadStore();
    let stopped = false;
    env.interrupt((op, path) => {
      stopped ||= (op === 'moved' && step === 'first' && path.endsWith('journal.1')) ||
          (op === 'moved' && step === 'second' && path.endsWith('journal.0')) ||
          (op === 'moved' && step === 'archive' && path.endsWith('.previous')) ||
          (op === 'write' && step === 'marker' && path.endsWith('journal.migrated'));
      if (stopped) throw Error('halt');
    });
    await assert.rejects(s.bumpCounters({ sentLuck: 1 }), /halt/, step);
    env.interrupt();
    const next = env.store();
    await next.loadStore();
    assert.equal(env.disk.get(next.getFind('a').photoUri), 'old');
    assert.equal(next.getSettings().sentLuck, 0);
    await next.bumpCounters({ sentLuck: 1 });
    assert.equal(next.getSettings().sentLuck, 1);
    assert.equal(env.disk.has(env.main), false);
  }
});

test('100 concurrent updates and two opens, recovery after a rejected write', async () => {
  const env = device(),
    s = env.store();
  await Promise.all([s.loadStore(), s.loadStore()]);
  env.interrupt((op) => {
    if (op === 'write') throw Error('full');
  });
  await assert.rejects(s.bumpCounters({ sentLuck: 1 }));
  env.interrupt();
  await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      i % 2 ? s.bumpCounters({ sentLuck: 1 }) : s.updateSettings({ seenBadges: ['b' + i] }),
    ),
  );
  const second = env.store();
  await second.loadStore();
  assert.equal(second.getSettings().sentLuck, 50);
  assert.equal(second.getSettings().seenBadges.length, 50);
  assert.deepEqual(second.journalSnapshot(), s.journalSnapshot());
});
test('recover the previous intact slot, no revival after deletion', async () => {
  const env = device(),
    s = env.store();
  await s.loadStore();
  await s.updateFind('a', { note: 'one' });
  await s.updateFind('a', { note: 'two' });
  env.disk.set('file:///doc/journal.0', 'bad');
  const t = env.store();
  await t.loadStore();
  assert.equal(t.getFind('a').note, 'one');
  await t.deleteFind('a');
  env.disk.set('file:///doc/journal.1', 'bad');
  const u = env.store();
  await u.loadStore();
  assert.equal(u.getFind('a'), undefined);
});
test('R2 fail after folder move or metadata write, keep old picture and metadata', async () => {
  for (const node of ['moved', 'write', 'move']) {
    const env = device(),
      s = env.store();
    await s.loadStore();
    env.disk.set('file:///stage/b.jpg', 'new');
    env.interrupt((op, path) => {
      if (node === op && (node !== 'move' || path.includes('journal.'))) throw Error('stop');
    });
    await assert.rejects(s.replaceJournal(JSON.stringify(fixture('b')), 'file:///stage/'));
    env.interrupt();
    const t = env.store();
    await t.loadStore();
    assert.equal(env.disk.get(t.getFind('a').photoUri), 'old');
  }
});
test('new generation defeats stale callbacks, export protects old photo until release', async () => {
  const env = device(),
    s = env.store();
  await s.loadStore();
  const prior = s.journalGeneration(),
    held = await s.leaseJournal();
  env.disk.set('file:///stage/a.jpg', 'new');
  await s.replaceJournal(JSON.stringify(fixture()), 'file:///stage/');
  await assert.rejects(s.updateFind('a', { city: 'old' }, prior));
  assert.equal(env.disk.get(photo), 'old');
  await held.release();
  assert.equal(env.disk.has(photo), false);
  const reopen = env.store();
  await reopen.loadStore();
  assert.equal(env.disk.get(reopen.getFind('a').photoUri), 'new');
  assert.equal(reopen.getFind('a').city, undefined);
});
