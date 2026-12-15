import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignAtScales, alignCandidate, grayView } from '../src/services/detector/pairAlignment.ts';
import { takePhotoPair } from '../src/services/detector/pairCapture.ts';

const box = { x: 0.5, y: 0.5, width: 0.075, height: 0.08 };
function scene(dx = 0, dy = 0, gradient = false) {
  const pixels = new Uint8Array(256 * 192);
  for (let i = 0; i < pixels.length; i++) {
    const x = i % 256 - dx;
    const y = Math.floor(i / 256) - dy;
    pixels[i] = gradient ? (x * 13 + y * 21) & 127 : (x * y * 419 + x * 59 + y * 107) & 127;
  }
  return { width: 256, height: 192, pixels };
}

test('photo alignment maps the same patch despite a change in exposure', () => {
  const next = scene(-7, 11);
  next.pixels = next.pixels.map((x) => x * 1.4 + 25);
  const match = alignCandidate(scene(), next, box);
  assert.ok(match);
  assert.equal(match.x, 0.5 - 7 / 256);
  assert.equal(match.y, 0.5 + 11 / 192);
  assert.equal(match.width, box.width);
});

test('ambiguous, stationary, clipped and textureless patches cannot corroborate a view', () => {
  assert.equal(alignCandidate(scene(), scene(), box), undefined);
  assert.equal(alignCandidate(scene(0, 0, true), scene(7, 3, true), box), undefined);
  assert.equal(alignCandidate(scene(), scene(8), { ...box, x: 0.02 }), undefined);
  assert.equal(alignCandidate(scene(), scene(5), { ...box, width: 0.01, height: 0.01 }), undefined);
  const flat = scene();
  flat.pixels.fill(90);
  assert.equal(alignCandidate(scene(), flat, box), undefined);
  assert.equal(alignCandidate(flat, scene(), box), undefined);
  assert.equal(alignCandidate(scene(), { ...scene(), width: 192 }, box), undefined);
});

test('scale comparison still requires a unique shift and a round trip', () => {
  const first = scene();
  const shifted = alignAtScales(first, scene(-7, 11), box);
  assert.deepEqual(shifted, alignCandidate(first, scene(-7, 11), box));
  assert.equal(alignAtScales(first, first, box), undefined);
  assert.equal(alignAtScales(scene(0, 0, true), scene(7, 3, true), box), undefined);
  assert.equal(alignAtScales(first, scene(7), { ...box, x: .01 }), undefined);
  assert.equal(alignAtScales(first, scene(7), { ...box, width: Number.NaN }), undefined);
});

test('alignment thumbnails respect native channel order and row padding', () => {
  const raw = { width: 1, height: 2, pixelFormat: 'bgra', buffer: new Uint8Array([40,80,0,255,1,1,0,100,0,255,1,1]).buffer };
  assert.deepEqual([...grayView(raw).pixels], [50,50]);
  assert.throws(() => grayView({ ...raw, pixelFormat: 'yuv' }));
});

test('two separate exposures are taken with a guidance interval and are retained for comparison', async () => {
  const calls: string[] = [];
  const pair = await takePhotoPair(async () => {
    calls.push('shutter');
    return { path: String(calls.length) };
  }, new AbortController().signal, assert.fail, async (ms) => { calls.push(String(ms)); });
  assert.deepEqual(calls, ['shutter', '850', 'shutter']);
  assert.deepEqual(pair, { path: '1', other: '3' });
});

test('loss of focus before or during exposure cancels and disposes only temporary photos', async () => {
  for (const stop of [0, 1, 2]) {
    const controller = new AbortController();
    const discarded: string[] = [];
    let shots = 0;
    if (stop === 0) controller.abort();
    const pair = await takePhotoPair(async () => {
      if (++shots === stop) controller.abort();
      return { path: String(shots) };
    }, controller.signal, (path) => discarded.push(path), async () => {});
    assert.equal(shots, stop);
    assert.equal(pair, undefined);
    assert.deepEqual(discarded, ['1', '2'].slice(0, stop));
  }
});

test('a missing or duplicate second shot leaves only the first one for standard scanning', async () => {
  for (const fail of [true, false]) {
    let shots = 0;
    const pair = await takePhotoPair(async () => {
      if (++shots === 2 && fail) throw new Error('busy');
      return { path: 'first' };
    }, new AbortController().signal, assert.fail, async () => {});
    assert.deepEqual(pair, { path: 'first', other: undefined });
  }
});
