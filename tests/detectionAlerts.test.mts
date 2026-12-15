import assert from 'node:assert/strict';
import { test } from 'node:test';

import { advanceDetectionAlerts, initialDetectionAlertState } from '../src/services/detector/detectionAlerts.ts';
import { advanceDetectionTracker, createDetectionTrackerState, type CloverDetectionBox } from '../src/services/detectionTracker.ts';

const config = {
  requiredStreak: 2,
  minLockConfidence: 0.5,
  maxMissedFrames: 1,
  iouThreshold: 0.2,
  smoothingFactor: 0.75,
  maxTracks: 5,
};
const clover = { x: 100, y: 100, width: 40, height: 40, confidence: 0.8 };
const otherClover = { ...clover, x: 300 };

function scanFrames(frames: CloverDetectionBox[][]) {
  let tracker = createDetectionTrackerState();
  let alerts = initialDetectionAlertState;
  return frames.map((boxes, index) => {
    const snapshot = advanceDetectionTracker(tracker, boxes, config);
    tracker = snapshot.state;
    const { state, shouldAlert } = advanceDetectionAlerts(alerts, snapshot, index * 167);
    alerts = state;
    return { state, snapshot, shouldAlert };
  });
}

test('a retained track alerts once through misses and drops in confidence', () => {
  const weakClover = { ...clover, confidence: 0.1 };
  const frames = scanFrames([[clover], [clover], [], [clover], [weakClover], [clover]]);

  assert.deepEqual(frames.map(({ shouldAlert }) => shouldAlert), [false, true, false, false, false, false]);
  const id = frames[1].snapshot.stableTracks[0].id;
  assert.equal(frames[2].snapshot.state.tracks[0].id, id);
  assert.equal(frames[2].snapshot.stableTracks.length, 0);
  assert.equal(frames[3].snapshot.stableTracks[0].id, id);
  assert.equal(frames[4].snapshot.stableTracks.length, 0);
  assert.equal(frames[5].snapshot.stableTracks[0].id, id);
});

test('a new track can alert after the previous track expires', () => {
  const frames = scanFrames([[clover], [clover], [], [], [clover], [clover]]);

  assert.deepEqual(frames.map(({ shouldAlert }) => shouldAlert), [false, true, false, false, false, true]);
  assert.equal(frames[3].state.lastStableAt.size, 0);
  assert.notEqual(frames[1].snapshot.stableTracks[0].id, frames[5].snapshot.stableTracks[0].id);
});

test('a prolonged drop in confidence re-arms the same track', () => {
  const weak = { ...clover, confidence: 0.1 };
  const frames = scanFrames([[clover], [clover], ...Array(14).fill([weak]), [clover]]);
  assert.equal(frames.at(-1)!.snapshot.stableTracks[0].id, frames[1].snapshot.stableTracks[0].id);
  assert.equal(frames.at(-1)!.shouldAlert, true);
});

test('one alert covers all tracks that lock together', () => {
  const frames = scanFrames([[clover, otherClover], [clover, otherClover], [], [otherClover]]);

  assert.deepEqual(frames.map(({ shouldAlert }) => shouldAlert), [false, true, false, false]);
  assert.equal(frames[1].snapshot.stableTracks.length, 2);
  assert.equal(frames[3].snapshot.stableTracks.length, 1);
});

test('an additional track alerts only after a new global lock onset', () => {
  const frames = scanFrames([[clover], [clover], [clover, otherClover], [clover, otherClover], [], [otherClover]]);

  assert.deepEqual(frames.map(({ shouldAlert }) => shouldAlert), [false, true, false, false, false, true]);
  assert.equal(frames[3].snapshot.stableTracks.length, 2);
  assert.equal(frames[5].snapshot.stableTracks.length, 1);
});
