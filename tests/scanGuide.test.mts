import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanGuide, uprightSize } from '../src/services/detector/frameMapping.ts';
test('center square stays centered under rotation and cover cropping', () => {
  for (const [w, h] of [
    [300, 400],
    [900, 1600],
    [500, 500],
  ])
    for (const turn of [0, 90, 180, 270] as const) {
      const { width, height } = uprightSize(w, h, turn);
      const actual = scanGuide(w, h, width, height, turn)!;
      assert.equal(actual.width, w);
      assert.equal(actual.height, w);
      assert.equal(actual.left, (width - w) / 2);
      assert.equal(actual.top, (height - w) / 2);
      const cover = scanGuide(w, h, 360, 740, turn)!;
      assert.ok(Math.abs(cover.left + cover.width / 2 - 180) < 0.001);
      assert.ok(Math.abs(cover.top + cover.height / 2 - 370) < 0.001);
    }
  assert.equal(scanGuide(0, 0, 100, 200), undefined);
});
