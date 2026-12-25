import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cloverSquare, coverAround, photoWindow } from '../src/services/detector/tiles.ts';

test('clover close-up is a padded square around the box, inside the image', () => {
  // 20% box in the middle of a 3024×4032 portrait photo → 1.25× its longer side (604.8 px).
  const mid = cloverSquare({ x: 0.5, y: 0.5, width: 0.2, height: 0.1 }, 3024, 4032);
  assert.deepEqual(mid, { left: 1134, top: 1638, side: 756 });
  for (const box of [
    { x: 0.02, y: 0.98, width: 0.1, height: 0.1 }, // corner: shifted inside
    { x: 0.5, y: 0.5, width: 0.9, height: 0.9 }, // huge: capped at the short side
    { x: 0.5, y: 0.5, width: 0.01, height: 0.01 }, // tiny: at least 7% of the short side
  ]) {
    const r = cloverSquare(box, 3024, 4032);
    assert.ok(r.left >= 0 && r.top >= 0 && r.left + r.side <= 3024 && r.top + r.side <= 4032, JSON.stringify({ box, r }));
    assert.ok(r.side >= Math.round(3024 * 0.07) && r.side <= 3024, JSON.stringify(r));
  }
});

test('photo check window is the short-side square, around the live lock, inside the photo', () => {
  assert.deepEqual(photoWindow(3024, 4032), { left: 0, top: 504, side: 3024 });
  assert.deepEqual(photoWindow(3024, 4032, { x: 0.3, y: 0.2 }), { left: 0, top: 0, side: 3024 });
  assert.deepEqual(photoWindow(3024, 4032, { x: 0.5, y: 0.6 }), { left: 0, top: 907, side: 3024 });
  assert.deepEqual(photoWindow(3024, 4032, { x: 0.5, y: 0.95 }), { left: 0, top: 1008, side: 3024 });
});

test('found popup crop covers the view and shows the clover in portrait and landscape photos', () => {
  const [w, h] = [334, 210];
  for (const aspect of [3 / 4, 4 / 3, 9 / 16]) {
    for (const box of [
      { x: 0.5, y: 0.5, width: 0.2, height: 0.15 },
      { x: 0.06, y: 0.95, width: 0.12, height: 0.1 }, // corner
      { x: 0.96, y: 0.04, width: 0.08, height: 0.08 },
      { x: 0.5, y: 0.5, width: 0.01, height: 0.01 }, // tiny
      { x: 0.5, y: 0.5, width: 1, height: 1 }, // fills the photo
    ]) {
      const r = coverAround(box, aspect, w, h);
      const at = JSON.stringify({ aspect, box, r });
      assert.ok(r.left <= 0 && r.top <= 0 && r.left + r.width >= w - 1e-6 && r.top + r.height >= h - 1e-6, at);
      assert.ok(Math.abs(r.width / r.height - aspect) < 1e-6, at);
      const [cx, cy, bw, bh] = [r.left + box.x * r.width, r.top + box.y * r.height, box.width * r.width, box.height * r.height];
      if (box.width === 1) {
        // Larger than any crop without gaps: the middle of the clover stays in the middle.
        assert.ok(Math.abs(cx - w / 2) < 1e-6 && Math.abs(cy - h / 2) < 1e-6, at);
      } else {
        assert.ok(cx - bw / 2 >= -1e-6 && cx + bw / 2 <= w + 1e-6 && cy - bh / 2 >= -1e-6 && cy + bh / 2 <= h + 1e-6, at);
      }
    }
  }
});
