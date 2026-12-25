import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Run the actual processor and decoder. Only React hooks and the native boundaries are stubbed.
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
  export const useRunOnJS = fn => result => fixture.deliver(() => fn(result));
  export const NitroModules = {box: value => ({unbox: () => value})};
  export const Images = {loadFromRawPixelData: image => image};
  export const loadDetector = async () => fixture.model;
  export const useResizePlugin = () => ({resize: (_, opts) => fixture.resize(opts)});
`);
const { fixture } = await import(bridge);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/useCloverFrameProcessor.ts')) {
      if (specifier === './model' || !specifier.startsWith('.')) return { url: bridge, shortCircuit: true };
      return next(specifier + '.ts', context);
    }
    if (context.parentURL?.endsWith('/inferenceRuntime.ts')) {
      if (!specifier.startsWith('.')) return { url: bridge, shortCircuit: true };
      return next(specifier + '.ts', context);
    }
    if (context.parentURL?.endsWith('/liveDetections.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { useCloverFrameProcessor } = await import('../src/services/detector/useCloverFrameProcessor.ts');
const { runStillInference } = await import('../src/services/detector/inferenceRuntime.ts');
hooks.deregister();

test('capture is opt-in per second, waits for the JS callback, owns the pixels and preserves live detections on conversion failure', async () => {
  const frame = { width: 1920, height: 1440, orientation: 'landscape-right' };
  const raw = new Float32Array(6 * 18900);
  [0.40, 0.45, 0.12, 0.14, 0.9].forEach((value, i) => { raw[18900 * i] = value; });
  const input = new Float32Array(960 * 960 * 3);
  for (let i = 1; i < input.length; i += 3) input[i] = .6;
  const buffer = new Uint8Array(1280 * 960 * 4).fill(191);
  let copies = 0;
  let failCopy = false;
  fixture.model = { runSync: () => [raw.buffer] };
  fixture.resize = (opts: { dataType: string; scale: object; crop: object }) => {
    if (opts.dataType === 'float32') return input;
    copies++;
    if (failCopy) throw new Error('camera unavailable');
    assert.deepEqual(opts.scale, { width: 1280, height: 960 });
    assert.deepEqual(opts.crop, { x: 0, y: 0, width: 1920, height: 1440 });
    return buffer;
  };
  fixture.deliver = (fn: () => void) => fn();
  const results: any[] = [];
  const stream = useCloverFrameProcessor((result) => results.push(result), true, 0);
  const run = stream.frameProcessor as unknown as (frame: object) => void;
  run(frame);
  assert.equal(copies, 0);
  assert.equal(results[0].image, undefined);
  assert.ok(results[0].details[0].patch);
  // Real camera callbacks are spaced by the FPS throttle. Keep mock stamps distinct too.
  await new Promise((resolve) => setTimeout(resolve, 5));
  stream.watchFrom.value = Date.now();
  let send: () => void;
  fixture.deliver = (fn: () => void) => { send = fn; };
  run(frame);
  assert.equal(copies, 1);
  buffer.fill(0);
  await runStillInference(new AbortController().signal, async (signal) => {
    run(frame);
    assert.equal(copies, 1);
    setTimeout(() => send(), 10);
    assert.equal(await stream.waitForLastFrame(signal), true);
    assert.equal(results.length, 2);
    assert.equal(new Uint8Array(results[1].image.unbox().buffer)[0], 191);
    assert.equal(results[1].rotation, 90);
    assert.equal(results[1].imageWidth, 1440);
    assert.equal(results[1].imageHeight, 1920);
    assert.deepEqual(results[1].boxes, results[0].boxes);
  });
  fixture.deliver = (fn: () => void) => fn();
  failCopy = true;
  stream.watchFrom.value = Date.now();
  run(frame);
  assert.equal(copies, 2);
  assert.equal(results[2].image, undefined);
  assert.deepEqual(results[2].boxes, results[0].boxes);
  stream.watchFrom.value = Date.now() - 1001;
  run(frame);
  assert.equal(copies, 2);
});
