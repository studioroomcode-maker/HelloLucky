import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkScan, createInferenceGate, createPhotoHandoffs, createPhotoScope } from '../src/services/detector/scanLifecycle.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test('still work drains the running frame and serializes across screens after cancellation', async () => {
  let owner = 0;
  let live = true;
  let running = 0;
  let maximum = 0;
  let updates = 0;
  const run = createInferenceGate((id) => { owner = id; }, () => live);
  const first = new AbortController();
  const firstEntered = deferred();
  const complete = deferred();
  const scan = run(first.signal, async (signal) => {
    maximum = Math.max(maximum, ++running);
    firstEntered.resolve();
    try {
      await complete.promise;
      checkScan(signal);
      updates++;
    } finally {
      running--;
    }
  });
  assert.ok(owner);
  assert.equal(running, 0);
  live = false;
  await firstEntered.promise;
  const firstOwner = owner;
  first.abort();
  await assert.rejects(scan, /cancelled/);
  const next = run(new AbortController().signal, async () => {
    maximum = Math.max(maximum, ++running);
    running--;
    return owner;
  });
  assert.equal(owner, firstOwner);
  complete.resolve();
  assert.ok((await next) > firstOwner);
  assert.equal(maximum, 1);
  assert.equal(updates, 0);
  assert.equal(owner, 0);
});

test('timed-out work keeps the lease until native completion', async () => {
  let owner = 0;
  const run = createInferenceGate((id) => { owner = id; }, () => false, 24, 10);
  const native = deferred();
  const entered = deferred();
  const first = run(new AbortController().signal, async () => {
    entered.resolve();
    await native.promise;
  });
  await entered.promise;
  await assert.rejects(first, /timed out/);
  assert.ok(owner);
  let overlaps = false;
  await assert.rejects(run(new AbortController().signal, async () => { overlaps = true; }), /still busy/);
  assert.equal(overlaps, false);
  native.resolve();
  await run(new AbortController().signal, async () => {});
  assert.equal(owner, 0);
});

test('capture transfers both files and keeps them through delayed operations and saves', () => {
  const removed: string[] = [];
  const files = createPhotoScope((uri) => removed.push(uri));
  const paths = { path: '/native-a.jpg', other: '/native-b.jpg' };
  files.own(paths.path);
  files.own(paths.other);
  files.own('file:///native-a.jpg');
  const handoffs = createPhotoHandoffs();
  const offered = handoffs.offer(paths, files);
  files.release();
  assert.equal(handoffs.claim(offered.id, '/journal.jpg', paths.other), undefined);
  assert.equal(handoffs.claim(undefined, paths.path, paths.other), undefined);
  const wide = handoffs.claim(offered.id, paths.path, paths.other);
  assert.ok(wide);
  const save = wide.files.retain();
  offered.cancel();
  wide.release();
  assert.deepEqual(removed, []);
  files.own('/late-export.jpg');
  save();
  save();
  assert.deepEqual(removed, ['file:///native-a.jpg', 'file:///native-b.jpg', 'file:///late-export.jpg']);
});

test('unclaimed registration expires and cannot delete a route-provided path', async () => {
  const filesRemoved: string[] = [];
  const removed = deferred();
  const files = createPhotoScope((uri) => { filesRemoved.push(uri); removed.resolve(); });
  const handoff = createPhotoHandoffs(5);
  const path = files.own('/camera.jpg');
  const offer = handoff.offer({ path }, files);
  files.release();
  assert.equal(handoff.claim(offer.id, path, '/journal.jpg'), undefined);
  await removed.promise;
  assert.equal(handoff.claim(offer.id, path), undefined);
  assert.deepEqual(filesRemoved, ['file:///camera.jpg']);
});

test('a JPEG exported after cancellation is deleted when its native work settles', async () => {
  const removed: string[] = [];
  const files = createPhotoScope((uri) => removed.push(uri));
  const source = files.own('/exposure.jpg');
  const native = deferred();
  const cleaned = deferred();
  const controller = new AbortController();
  const run = createInferenceGate(() => {}, () => false);
  const scan = run(controller.signal, async (signal) => {
    const release = files.retain();
    try {
      await native.promise;
      files.own('/export.jpg');
      checkScan(signal);
      assert.fail('The result of a cancelled scan must not be published');
    } finally {
      release();
      cleaned.resolve();
    }
  });
  controller.abort();
  await assert.rejects(scan, /cancelled/);
  files.release();
  assert.deepEqual(removed, []);
  native.resolve();
  await cleaned.promise;
  assert.deepEqual(removed, [`file://${source}`, 'file:///export.jpg']);
});
