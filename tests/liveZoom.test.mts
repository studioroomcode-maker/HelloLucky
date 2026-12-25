import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import type { CloverDetectionBox, DetectionView } from '../src/services/detectionTracker.ts';
import { modelBoxToUpright, touchesEdge, uprightSize, zoomCrop } from '../src/services/detector/frameMapping.ts';

// The real processor and decoder. Only React hooks and the native boundaries are stubbed.
const bridge = 'data:text/javascript,' + encodeURIComponent(`
  export const fixture = {};
  export const useEffect = (effect) => effect();
  export const useMemo = (fn) => fn();
  export const useRef = current => ({current});
  export const useState = initial => [initial ?? fixture.model, () => {}];
  export const Platform = { OS: 'android' };
  export const Worklets = {createSharedValue: value => ({value})};
  export const useSharedValue = Worklets.createSharedValue;
  export const useFrameProcessor = fn => fn;
  export const runAtTargetFps = (_, fn) => fn();
  export const useRunOnJS = fn => fn;
  export const NitroModules = {box: value => ({unbox: () => value})};
  export const Images = {loadFromRawPixelData: image => image};
  export const loadDetector = async () => fixture.model;
  export const useResizePlugin = () => ({resize: (_, opts) => fixture.resize(opts)});
`);
const { fixture } = await import(bridge);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const processor = context.parentURL?.endsWith('/useCloverFrameProcessor.ts');
    if (processor && specifier === './model') return { url: bridge, shortCircuit: true };
    if (processor || /\/(inferenceRuntime|liveDetections)\.ts$/.test(context.parentURL ?? '')) {
      return specifier.startsWith('.') ? next(specifier + '.ts', context) : { url: bridge, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { useCloverFrameProcessor } = await import('../src/services/detector/useCloverFrameProcessor.ts');
const { advanceLiveDetectionTracker, createEmptyLiveDetectionSnapshot } = await import('../src/services/detector/liveDetections.ts');
hooks.deregister();

const box = (x: number, y: number, size: number, confidence = 0.8): CloverDetectionBox =>
  ({ x, y, width: size, height: size, confidence });
const viewAt = (i: number): DetectionView => (i % 3 === 2 ? 'zoom' : 'wide');

function play(frames: number, see: (view: DetectionView, i: number) => CloverDetectionBox[], from = createEmptyLiveDetectionSnapshot(), start = 0) {
  const history = [];
  let snapshot = from;
  for (let i = start; i < start + frames; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, see(viewAt(i), i), [], undefined, viewAt(i));
    history.push(snapshot);
  }
  return history;
}

test('without zoom frames every tracking result equals the original', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const plain = (snapshot: unknown) => JSON.parse(JSON.stringify(snapshot, (key, value) => (key === 'view' ? undefined : value)));
  for (let run = 0; run < 40; run++) {
    const plants = Array.from({ length: 7 }, () => box(random() * 1440, random() * 1440, 30 + random() * 200));
    let original = createEmptyLiveDetectionSnapshot();
    let tagged = createEmptyLiveDetectionSnapshot();
    for (let i = 0; i < 40; i++) {
      const seen = plants.filter(() => random() < 0.7).map((p) =>
        ({ ...p, x: p.x + random() * 40, y: p.y + random() * 40, confidence: 0.25 + random() * 0.6 }));
      const ids: string[] = [];
      const taggedIds: string[] = [];
      original = advanceLiveDetectionTracker(original.state, seen.slice(0, 5), seen.slice(5), ids);
      tagged = advanceLiveDetectionTracker(tagged.state, seen.slice(0, 5), seen.slice(5), taggedIds, 'wide');
      assert.ok(!JSON.stringify(original).includes('"view"'));
      assert.deepEqual(plain(tagged), plain(original));
      assert.deepEqual(taggedIds, ids);
    }
  }
});

test('a plant seen only by the zoom locks on its fourth zoom frame and never flickers', () => {
  const history = play(24, (view) => (view === 'zoom' ? [box(700, 900, 60)] : []));
  assert.deepEqual(history.map((s) => s.primary.stableTracks.length), Array.from({ length: 24 }, (_, i) => Number(i >= 11)));
  assert.ok(history.slice(2).every((s) => s.primary.tracks[0].id === 'track-1' && s.primary.tracks[0].missedFrames === 0));
});

test('a large plant seen only by the whole view stays locked through zoom frames', () => {
  const history = play(24, (view) => (view === 'wide' ? [box(720, 960, 1000)] : []));
  assert.deepEqual(history.map((s) => s.primary.stableTracks.length), Array.from({ length: 24 }, (_, i) => Number(i >= 4)));
});

test('a plant that really disappears unlocks at once and expires, whichever view saw it', () => {
  for (const seenBy of ['wide', 'zoom'] as const) {
    const before = play(12, (view) => (view === seenBy ? [box(700, 900, 60)] : [])).at(-1)!;
    assert.equal(before.primary.stableTracks.length, 1);
    const after = play(12, () => [], before, 12);
    const firstMiss = seenBy === 'wide' ? 0 : 2;
    assert.ok(after.slice(firstMiss).every((s) => s.shown.length === 0));
    assert.equal(after.at(-1)!.state.primary.tracks.length, 0);
  }
});

test('extra tracks are held through the other view too', () => {
  let snapshot = createEmptyLiveDetectionSnapshot();
  for (let i = 0; i < 12; i++) {
    snapshot = advanceLiveDetectionTracker(snapshot.state, [box(300, 300, 60)], viewAt(i) === 'wide' ? [box(900, 900, 60)] : [], undefined, viewAt(i));
  }
  assert.equal(snapshot.shown.length, 2);
});

test('the zoom crop is even and centered, and its boxes land on the same upright pixels', () => {
  for (const [w, h] of [[1920, 1440], [1440, 1080], [4032, 3024], [1280, 720]]) {
    const crop = zoomCrop(w, h);
    assert.ok(Object.values(crop).every((v) => v % 2 === 0));
    assert.equal(crop.x * 2 + crop.width, w);
    assert.equal(crop.y * 2 + crop.height, h);
    assert.ok(Math.abs(crop.width / Math.min(w, h) - 2 / 3) < 0.01);
    // The same raw rectangle expressed in both inputs.
    const raw = { x: w / 2 + 100, y: h / 2 - 70, width: 48, height: 60 };
    const whole = Math.min(w, h);
    const input = (left: number, top: number, side: number) => ({
      x: (raw.x - left) * 960 / side, y: (raw.y - top) * 960 / side,
      width: raw.width * 960 / side, height: raw.height * 960 / side, confidence: 0.8,
    });
    for (const turn of [0, 90, 180, 270] as const) {
      const wide = modelBoxToUpright(input((w - whole) / 2, (h - whole) / 2, whole), w, h, turn, 960);
      const zoom = modelBoxToUpright(input(crop.x, crop.y, crop.width), w, h, turn, 960, crop.width);
      const size = uprightSize(w, h, turn);
      for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(wide[key] - zoom[key]) < 1e-6);
      const [dx, dy] = { 0: [100, -70], 90: [70, 100], 180: [-100, 70], 270: [-70, -100] }[turn];
      assert.ok(Math.abs(zoom.x - size.width / 2 - dx) < 1e-6 && Math.abs(zoom.y - size.height / 2 - dy) < 1e-6);
    }
  }
  assert.deepEqual(zoomCrop(1920, 1440), { x: 480, y: 240, width: 960, height: 960 });
});

test('boxes cut by the border are recognized on all four sides', () => {
  assert.equal(touchesEdge(box(480, 480, 900), 960), false);
  for (const [x, y] of [[50, 480], [910, 480], [480, 50], [480, 910]]) assert.equal(touchesEdge(box(x, y, 100), 960), true);
});

test('the processor looks wide, wide, zoom, drops cut boxes, and stays wide during the shutter recheck', () => {
  const output = new Float32Array(6 * 18900);
  // One whole plant and one cut by the left border.
  [[0.5, 0.01], [0.5, 0.5], [0.1, 0.1], [0.1, 0.1], [0.9, 0.8]].forEach((row, i) => row.forEach((v, j) => { output[18900 * i + j] = v; }));
  const input = new Float32Array(960 * 960 * 3).fill(0.5);
  let crops: unknown[] = [];
  fixture.model = { runSync: () => [output.buffer] };
  fixture.resize = (opts: { dataType: string }) => {
    if (opts.dataType !== 'float32') throw new Error('no image');
    crops.push('crop' in opts ? opts.crop : null);
    return input;
  };
  const results: any[] = [];
  const start = (zoom?: boolean) => {
    crops = [];
    results.length = 0;
    const stream = useCloverFrameProcessor((result) => results.push(result), true, 0, zoom);
    const run = stream.frameProcessor as unknown as (frame: object) => void;
    return { stream, run: (n: number) => { for (let i = 0; i < n; i++) run({ width: 1920, height: 1440, orientation: 'portrait' }); } };
  };
  const crop = { x: 480, y: 240, width: 960, height: 960 };

  start().run(6);
  assert.deepEqual(crops, Array(6).fill(null));
  assert.ok(results.every((r) => r.view === 'wide' && r.boxes.length === 2));

  const { stream, run } = start(true);
  run(6);
  assert.deepEqual(crops, [null, null, crop, null, null, crop]);
  assert.deepEqual(results.map((r) => r.view), ['wide', 'wide', 'zoom', 'wide', 'wide', 'zoom']);
  assert.deepEqual(results.map((r) => r.boxes.length), [2, 2, 1, 2, 2, 1]);
  assert.ok(Math.abs(results[0].boxes[0].width - 144) < 1e-3);
  assert.ok(Math.abs(results[2].boxes[0].width - 96) < 1e-3);
  stream.watchFrom.value = Date.now();
  run(6);
  assert.deepEqual(crops.slice(6), Array(6).fill(null));
  stream.watchFrom.value = 0;
  run(3);
  assert.deepEqual(crops.slice(12), [null, null, crop]);
});

test('a field-test bundle never shares its transform cache with a normal one', () => {
  const version = (flag: string) => spawnSync(process.execPath, ['-p', "require('./metro.config.js').cacheVersion"], {
    env: { ...process.env, EXPO_PUBLIC_CLOVER_ZOOM: flag }, encoding: 'utf8',
  }).stdout;
  assert.match(version('1'), /-clover-zoom/);
  assert.doesNotMatch(version(''), /clover-zoom/);
});

test('the release check refuses the field-test flag', () => {
  const run = (extra: object) => spawnSync(process.execPath, ['scripts/check_release.mjs'], { env: { ...process.env, ...extra }, encoding: 'utf8' });
  const refused = run({ EXPO_PUBLIC_CLOVER_ZOOM: '1', EAS_BUILD_PROFILE: 'production' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /EXPO_PUBLIC_CLOVER_ZOOM/);
  assert.equal(run({ EXPO_PUBLIC_CLOVER_ZOOM: '' }).status, 0);
});
