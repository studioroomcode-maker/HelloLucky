import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceDetectionTracker, createDetectionTrackerState } from '../src/services/detectionTracker.ts';
import { DETECTOR } from '../src/config/detector.ts';
import { inspectLeaves, ViewSequence, type LeafDetail } from '../src/services/detector/bestView.ts';
import { confirmShutter } from '../src/services/detector/shutter.ts';

const plant = { x: 60, y: 60, width: 80, height: 80, confidence: 0.73 };
const originalBox = { x: .5, y: .5, width: .25, height: .25 };

function leaves(lobes: number, contrast = 1) {
  const rgb = new Float32Array(120 * 120 * 3);
  for (let y = 0; y < 120; y++) {
    for (let x = 0; x < 120; x++) {
      const r = Math.hypot(x - 60, y - 60);
      const theta = Math.atan2(y - 60, x - 60);
      const leaf = r < 27 + 10 * Math.cos(theta * lobes);
      const v = 0.4 + contrast * (leaf ? 0.28 : -0.20);
      rgb.set([v * 0.6, v, v * 0.5], (y * 120 + x) * 3);
    }
  }
  return rgb;
}

const clear = inspectLeaves(leaves(4), 120, plant)!;
const partial = inspectLeaves(leaves(4, .33), 120, plant)!;

test('four separated lobes outrank a low contrast view, clipped, dark and overexposed frames are skipped', () => {
  assert.ok(clear.visibility > partial.visibility);
  assert.ok(clear.visibility > inspectLeaves(leaves(3), 120, plant)!.visibility);
  assert.equal(inspectLeaves(leaves(4), 120, { ...plant, x: 12 }), null);
  assert.equal(inspectLeaves(leaves(4), 120, { ...plant, width: 9, height: 11 }), null);
  for (const light of [0, 1]) {
    assert.equal(inspectLeaves(leaves(4).fill(light), 120, plant), null);
  }
});

function clip(target = 'track-1', anchor = partial) {
  let tracker = createDetectionTrackerState();
  const sequence = new ViewSequence<string>(100, {
    id: target, box: plant, detail: anchor, at: 0, rotation: 0, width: 300, height: 200,
  });
  function at(ms: number, detail: LeafDetail | null = partial, opts: {
    rival?: boolean; x?: number; rotation?: 0 | 90; id?: number; missing?: boolean; near?: boolean;
  } = {}) {
    const main = { ...plant, x: opts.x ?? plant.x };
    const rival = { ...plant, x: opts.near ? 106 : 220, confidence: .99 };
    const boxes = opts.missing ? [] : opts.rival ? [rival, main] : [main];
    const ids: string[] = [];
    const next = advanceDetectionTracker(tracker, boxes, DETECTOR.tracker, ids);
    tracker = next.state;
    sequence.observe({
      at: 100 + ms, image: 'frame-' + ms, id: opts.id ?? 100, rotation: opts.rotation ?? 0,
      details: opts.rival ? [{ ...clear, visibility: 1 }, detail] : [detail],
    }, boxes, ids, next.tracks, 300, 200);
  }
  return { at, finish: () => sequence.finish() };
}

test('same tracked clover wins over a more confident neighbour and returns raw coordinates of the best middle frame', () => {
  const { at, finish } = clip();
  at(10);
  at(200, partial, { rival: true, x: 65 });
  at(405, clear, { rival: true, x: 71 });
  at(610, partial, { x: 76 });
  at(825, partial, { x: 83 });
  assert.equal(finish()?.image, 'frame-405');
  assert.deepEqual(finish()?.box, { x: 71 / 300, y: 60 / 200, width: 80 / 300, height: 80 / 200 });
});

test('a single miss can recover, old requests, extra time, and out-of-order callbacks cannot win', () => {
  const { at, finish } = clip();
  at(0);
  at(200);
  at(400, null, { missing: true });
  at(590);
  at(760);
  at(810, clear, { id: 99 });
  at(600, clear);
  at(1001, clear);
  assert.equal(finish()?.image, 'frame-0');
});

const inverted = { ...clear, patch: [...clear.patch].map((v) => String.fromCharCode(319 - v.charCodeAt(0))).join('') };

test('a different plant in the same position after the shutter cannot inherit the live track', () => {
  const { at, finish } = clip('track-1', inverted);
  for (const ms of [0, 200, 400, 610, 810]) at(ms, clear);
  assert.equal(finish(), undefined);
});

test('never switch plants after a break, a different pattern, ambiguous crossing or orientation change', () => {
  for (const mode of ['changed', 'gap', 'crossed', 'turned', 'lost']) {
    const { at, finish } = clip();
    at(10);
    at(200);
    at(400, clear);
    at(610);
    if (mode === 'changed') at(800, inverted);
    if (mode === 'gap') {
      const other = clip();
      other.at(0); other.at(170); other.at(601); other.at(830);
      assert.equal(other.finish(), undefined);
      continue;
    }
    if (mode === 'crossed') at(820, clear, { x: 24, rival: true, near: true });
    if (mode === 'turned') at(820, clear, { rotation: 90 });
    if (mode === 'lost') {
      const other = clip('track-3');
      for (const ms of [0, 200, 400, 600, 800]) other.at(ms);
      assert.equal(other.finish(), undefined);
      continue;
    }
    assert.equal(finish(), undefined, mode);
  }
});

test('short or unstable glimpses are not recoveries', () => {
  const { at, finish } = clip();
  at(100); at(350); at(700);
  assert.equal(finish(), undefined);
});

function job() {
  const events: string[] = [];
  const controller = new AbortController();
  const selected = { image: 'winner', rotation: 90 as const, box: originalBox, at: 600, visibility: 0.75 };
  const config = {
    signal: controller.signal, original: 'original', selected,
    checkPhoto: async () => { events.push('original'); return undefined as typeof originalBox | undefined; },
    exportView: async () => { events.push('export'); return 'winner.jpg'; },
    recheck: async () => { events.push('verify'); return { ...originalBox, x: .51 } as typeof originalBox | undefined; },
    save: async (path: string, ai: boolean, box: typeof originalBox) => {
      assert.equal(ai, true);
      events.push('save ' + path + ' at ' + box.x);
      return 'find-id';
    },
    discard: (path: string) => events.push('discard ' + path),
  };
  return { config, events, controller };
}

test('original success always wins, including when optional image export would fail', async () => {
  const { config, events } = job();
  config.checkPhoto = async () => originalBox;
  config.exportView = async () => { throw new Error('no preview'); };
  assert.equal(await confirmShutter(config), 'find-id');
  assert.deepEqual(events, ['save original at 0.5']);
});

test('only recheck the selected JPEG and save that exact JPEG and its redetected box', async () => {
  const { config, events } = job();
  assert.equal(await confirmShutter(config), 'find-id');
  assert.deepEqual(events, ['original', 'export', 'verify', 'save winner.jpg at 0.51', 'discard winner.jpg']);
});

test('no verified original and no eligible sequence means no retry', async () => {
  const { config, events } = job();
  assert.equal(await confirmShutter({ ...config, selected: undefined }), undefined);
  assert.deepEqual(events, ['original']);
});

test('verification errors, cancellation and a rejected video never auto-save, temporary JPEG is discarded', async () => {
  for (const scenario of ['runtime', 'cancel', 'reject']) {
    const { config, events, controller } = job();
    config.recheck = async () => {
      if (scenario === 'runtime') throw new Error('verifier');
      if (scenario === 'cancel') controller.abort();
      return scenario === 'cancel' ? originalBox : undefined;
    };
    if (scenario === 'runtime') await assert.rejects(confirmShutter(config), /verifier/);
    else assert.equal(await confirmShutter(config), undefined);
    assert.deepEqual(events, ['original', 'export', 'discard winner.jpg']);
  }
});

test('a failed original check is an error, never a reason to promote another frame', async () => {
  const { config, events } = job();
  config.checkPhoto = async () => { throw new Error('failed'); };
  await assert.rejects(confirmShutter(config), /failed/);
  assert.deepEqual(events, []);
});
