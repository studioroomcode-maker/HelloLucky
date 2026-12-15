import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { DETECTOR } from '../src/config/detector.ts';
import { advanceDetectionTracker, createDetectionTrackerState } from '../src/services/detectionTracker.ts';
import { decodeYolo } from '../src/services/detector/yoloDecode.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/liveDetections.ts') && specifier.startsWith('.')) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
const { advanceLiveDetectionTracker, createEmptyLiveDetectionSnapshot, decodeLiveDetections } = await import(
  '../src/services/detector/liveDetections.ts'
);
hooks.deregister();

const scene = Array.from({ length: 8 }, (_, i) => ({
  x: 0.125 + (i % 4) * 0.25,
  y: 0.25 + Math.floor(i / 4) * 0.5,
  width: 0.06,
  height: 0.08,
  confidence: 0.95 - i * 0.05,
}));

function tensor(boxes: (typeof scene[number] & { threeLeafScore?: number })[]) {
  const n = DETECTOR.decode.numAnchors;
  const output = new Float32Array(6 * n);
  boxes.forEach((box, i) => {
    output[i] = box.x;
    output[n + i] = box.y;
    output[2 * n + i] = box.width;
    output[3 * n + i] = box.height;
    output[4 * n + i] = box.confidence;
    output[5 * n + i] = box.threeLeafScore ?? 0;
  });
  return output;
}

test('eight stationary detections stabilize with the five primary tracks first', () => {
  const { primary, extra } = decodeLiveDetections(tensor(scene), DETECTOR.decode);
  let snapshot = createEmptyLiveDetectionSnapshot();
  for (let i = 1; i <= DETECTOR.tracker.requiredStreak; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, primary, extra);
    if (i < DETECTOR.tracker.requiredStreak) {
      assert.ok(snapshot.shown.every((track) => !track.id.startsWith('extra-')));
    }
  }
  assert.equal(snapshot.primary.stableTracks.length, 5);
  assert.equal(snapshot.shown.length, 8);
  assert.ok(snapshot.shown.every((track) => track.isStable));
  assert.deepEqual(snapshot.shown.slice(0, 5), snapshot.primary.stableTracks);
  const ids = snapshot.shown.map((track) => track.id);
  assert.deepEqual(ids.slice(5), snapshot.state.extra.tracks.map((track) => track.id));
  assert.equal(new Set(ids).size, 8);
});

test('expanded NMS and secondary tracking preserve the old primary boxes, ordering and IDs', () => {
  const moved = scene.map((box) => ({ ...box, x: box.x + 0.01 }));
  const swapped = moved.map((box, i) => i === 6 ? { ...box, confidence: 0.995 } : box);
  const original = [...scene, { ...scene[0], confidence: 0.9 }, { ...scene[1], threeLeafScore: 0.99 }];
  let baseline = createDetectionTrackerState();
  let snapshot = createEmptyLiveDetectionSnapshot();

  for (const boxes of [original, original, original, original, swapped, moved.slice(0, 4), [], scene, scene]) {
    const output = tensor(boxes);
    const { primary, extra } = decodeLiveDetections(output, DETECTOR.decode);
    const baselineBoxes = decodeYolo(output, DETECTOR.decode);
    assert.deepEqual(primary, baselineBoxes);
    const expected = advanceDetectionTracker(baseline, baselineBoxes, DETECTOR.tracker);
    snapshot = advanceLiveDetectionTracker(snapshot.state, primary, extra);
    assert.deepEqual(snapshot.primary, expected);
    baseline = expected.state;
  }
});

test('only eligible boxes at post-NMS ranks six through eight qualify', () => {
  const boxes = [
    ...scene.slice(0, 5),
    { ...scene[5], height: 0.121 },
    { ...scene[6], width: 0.12 },
    { ...scene[7], width: 0.121 },
    { ...scene[7], x: 0.5, y: 0.5, confidence: 0.5 },
  ];
  const { extra } = decodeLiveDetections(tensor(boxes), DETECTOR.decode);
  assert.deepEqual(extra.map((box) => box.x), [scene[6].x * DETECTOR.inputSize]);

  const weak = scene.map((box, i) => i < 5 ? box : { ...box, confidence: 0.349 });
  const decoded = decodeLiveDetections(tensor(weak), DETECTOR.decode);
  let snapshot = createEmptyLiveDetectionSnapshot();
  for (let i = 0; i < DETECTOR.tracker.requiredStreak; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, decoded.primary, decoded.extra);
  }
  assert.equal(snapshot.primary.stableTracks.length, 5);
  assert.deepEqual(snapshot.shown, snapshot.primary.stableTracks);
  assert.equal(snapshot.state.extra.tracks.length, 0);
});

test('dropped extra ranks disappear immediately and recover their IDs after a brief gap', () => {
  const { primary, extra } = decodeLiveDetections(tensor(scene), DETECTOR.decode);
  let snapshot = createEmptyLiveDetectionSnapshot();
  for (let i = 0; i < DETECTOR.tracker.requiredStreak; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, primary, extra);
  }
  const ids = snapshot.shown.map((track) => track.id);
  const dropped = decodeLiveDetections(tensor(scene.slice(0, 5)), DETECTOR.decode);
  snapshot = advanceLiveDetectionTracker(snapshot.state, dropped.primary, dropped.extra);
  assert.deepEqual(snapshot.shown.map((track) => track.id), ids.slice(0, 5));
  snapshot = advanceLiveDetectionTracker(snapshot.state, primary, extra);
  assert.deepEqual(snapshot.shown.map((track) => track.id), ids);
});

test('an extra needs a primary lock and yields to visible primary hints as well as locks', () => {
  const extra = { x: 200, y: 100, width: 40, height: 40, confidence: 0.8 };
  const primary = { ...extra, x: 80, confidence: 0.9 };
  const hint = { ...extra, x: 220 };
  let snapshot = createEmptyLiveDetectionSnapshot();
  for (let i = 0; i < DETECTOR.tracker.requiredStreak; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, [], [extra]);
  }
  assert.ok(snapshot.state.extra.tracks[0].isStable);
  assert.deepEqual(snapshot.shown, []);

  for (let i = 0; i < DETECTOR.tracker.requiredStreak; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, [primary], [extra]);
  }
  const extraId = snapshot.shown[1].id;
  for (let i = 1; i < DETECTOR.hint.minStreak; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, [primary, hint], [extra]);
    assert.equal(snapshot.shown[1].id, extraId);
  }
  snapshot = advanceLiveDetectionTracker(snapshot.state, [primary, hint], [extra]);
  assert.equal(snapshot.primary.candidateTracks.length, 1);
  assert.equal(snapshot.shown[1].id, snapshot.primary.candidateTracks[0].id);
  assert.ok(!snapshot.shown.some((track) => track.id === extraId));
  snapshot = advanceLiveDetectionTracker(snapshot.state, [primary, hint], [extra]);
  assert.deepEqual(snapshot.shown, snapshot.primary.stableTracks);
});
