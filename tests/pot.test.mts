import { test } from 'node:test';
import assert from 'node:assert/strict';

import { potSide } from '../src/pot.ts';

test('the pot on the find screen never stands on the clover frame', () => {
  const scene = { width: 390, height: 402, k: 1 };
  const at = (left: number, top: number, side: number, stage = 3) => potSide({ left, top, width: side, height: side }, scene, stage);
  assert.equal(potSide(undefined, scene, 3), 'right', 'no frame');
  assert.equal(at(160, 100, 80), 'right', 'small, in the middle');
  assert.equal(at(20, 200, 120), 'right', 'on the left');
  assert.equal(at(300, 60, 80), 'right', 'above the plant');
  assert.equal(at(200, 120, 170), 'left', 'big, lower right');
  assert.equal(at(60, 60, 270), undefined, 'fills the photo');
  // The same frame is clear of a seed but not of a grown plant.
  assert.equal(at(280, 180, 80, 0), 'right');
  assert.equal(at(280, 180, 80, 5), 'left');
  // Scales with the screen.
  assert.equal(potSide({ left: 220, top: 132, width: 187, height: 187 }, { width: 429, height: 442, k: 1.1 }, 3), 'left');
});
