import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { DETECTOR } from '../src/config/detector.ts';
import { verifyPair, VerificationError } from '../src/services/detector/verification.ts';

// Substitute only native boundaries. Exercise the real decoder, tile planning,
// mapping, crop selection and verification against deterministic tensors.
const bridge = 'data:text/javascript,' + encodeURIComponent(`
  export const fixture = {};
  export const EncodingType = { Base64: 'base64' };
  export const readAsStringAsync = async () => '';
  export const Images = { loadFromFileAsync: async (path) => path === 'second' ? fixture.other : fixture.image };
  export const loadDetector = async () => ({ run: fixture.detect });
  export const loadVerifier = async () => ({ run: fixture.verify });
  export const fieldTrialEnabled = () => fixture.trial;
  export const loadFieldVerifier = async () => ({ run: fixture.field });
  export const independentTrialEnabled = () => fixture.independent;
  export const loadIndependentVerifier = async () => ({ run: fixture.fresh });
  export const rankedTrialEnabled = () => fixture.ranked;
  export const loadRankedDetector = async () => ({ run: fixture.rankDetect });
`);
const { fixture } = await import(bridge);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/wideScan.ts') || context.parentURL?.endsWith('/pairScan.ts')) {
      if (['./model', 'expo-file-system/legacy', 'react-native-nitro-image'].includes(specifier)) {
        return { url: bridge, shortCircuit: true };
      }
      if (specifier.startsWith('.')) return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const { findInPhoto, recheckVideoFrame, wideScan } = await import('../src/services/detector/wideScan.ts');
const { pairScan, zoomWindows } = await import('../src/services/detector/pairScan.ts');
hooks.deregister();

test('the default recognition path stays on the evaluated 1.0.10 weights and decision rules', () => {
  // Re-baseline only after comparing recall and false positives on the same footage.
  const hash = (name: string) => createHash('sha256')
    .update(readFileSync(new URL('../assets/model/' + name, import.meta.url))).digest('hex');
  assert.equal(hash('clover.tflite'), '79fd4198cdb4c7a7c89c1fe02893b879da18c1374c35efd48b58157e054178c9');
  assert.equal(hash('clover_verifier.tflite'), '2792d2cccd1f39ab3054ab1894298b2e101228c823fea5113dc379ba13ae56a8');
  assert.equal(DETECTOR.targetFps, 6);
  assert.deepEqual(DETECTOR.decode, {
    numAnchors: 18900, numClasses: 2, inputSize: 960, coordsAreNormalized: true,
    minConfidence: 0.25, iouThreshold: 0.45, maxBoxes: 5, keepClassIndex: 0,
  });
  assert.deepEqual(DETECTOR.tracker, {
    requiredStreak: 4, minLockConfidence: 0.35, maxMissedFrames: 3,
    iouThreshold: 0.2, smoothingFactor: 0.7, maxTracks: 5,
  });
  assert.deepEqual(DETECTOR.verifier, { inputSize: 224, cropPad: 1.5, minProbability: 0.25 });
});

function setup(width = 1440, height = 1440) {
  fixture.trial = false;
  fixture.independent = false;
  fixture.ranked = false;
  const runs = { detect: 0, verify: 0, savedWidth: 0 };
  function image(w: number, h: number) {
    return {
      width: w, height: h,
      resizeAsync: image,
      rotateAsync: () => image(w, h),
      cropAsync: (x: number, y: number, r: number, b: number) => image(r - x, b - y),
      toRawPixelDataAsync: () => ({ pixelFormat: 'RGB', width: w, height: h, buffer: new ArrayBuffer(w * h * 3) }),
      saveToTemporaryFileAsync: () => { runs.savedWidth = w; return '/fixture.jpg'; },
    };
  }
  fixture.image = image(width, height);
  fixture.detect = () => { runs.detect++; return [tensor()]; };
  fixture.verify = () => { runs.verify++; return [new Float32Array([0.25]).buffer]; };
  return runs;
}

function tensor(...scores: number[]) {
  const n = 18900;
  const raw = new Float32Array(6 * n);
  scores.forEach((score, i) => {
    raw[i] = 0.25 + i * 0.25;
    raw[n + i] = 0.5;
    raw[2 * n + i] = raw[3 * n + i] = 0.125;
    raw[4 * n + i] = score;
    raw[5 * n + i] = i === 2 ? 0.99 : 0.01;
  });
  return raw.buffer;
}

test('video recheck requires strict detection, matching location and strong verification in the selected JPEG', async () => {
  const target = { x: .25, y: .5, width: .125, height: .125 };
  for (const [confidence, verification, accepted] of [[.95, .88, true], [.59, .95, false], [.95, .84, false]] as const) {
    const runs = setup(960, 960);
    fixture.detect = () => [++runs.detect === 1 ? tensor() : tensor(confidence)];
    fixture.verify = () => { runs.verify++; return [Float32Array.of(verification).buffer]; };
    const result = await recheckVideoFrame('video.jpg', target);
    assert.deepEqual(result, accepted ? target : undefined);
    assert.equal(runs.verify, confidence < .60 ? 0 : 2);
  }
  const runs = setup(960, 960);
  fixture.detect = () => [tensor(.99)];
  fixture.verify = () => { runs.verify++; return [Float32Array.of(.99).buffer]; };
  // Within the ordinary handheld shutter's search radius but in a different plant.
  assert.equal(await recheckVideoFrame('video.jpg', { ...target, x: .40 }), undefined);
  assert.equal(runs.verify, 0);
});

test('ranked shadow can pick the second box without replacing a hit or emitting a new one', async () => {
  for (const accepted of [true, false]) {
    setup(960, 960);
    fixture.ranked = true;
    fixture.detect = () => [accepted ? tensor(.9) : tensor()];
    fixture.rankDetect = () => [tensor(.9, .8, .7, .6)];
    let calls = 0;
    fixture.fresh = () => [Float32Array.of(++calls <= 2 ? .55 : .95).buffer];
    const observations: unknown[] = [];
    const found = await findInPhoto('photo', undefined, (entry) => observations.push(entry));
    assert.equal(found?.x, accepted ? .25 : undefined);
    assert.equal(calls, 4);
    assert.deepEqual(observations, [{
      selected: 2, inspected: 2, box: { x: .5, y: .5, width: .125, height: .125 },
    }]);
  }
});

test('ranked comparison skips live locks and cannot block a result on failure', async () => {
  setup(960, 960);
  fixture.ranked = true;
  fixture.detect = () => [tensor(.9)];
  let comparisons = 0;
  fixture.rankDetect = () => { comparisons++; throw new Error('unavailable'); };
  assert.equal((await findInPhoto('photo'))?.x, .25);
  await findInPhoto('photo', { x: .25, y: .5, width: .125, height: .125 });
  assert.equal(comparisons, 1);
});

test('high agreement remains a diagnostic when the normal detector misses', async () => {
  setup(960, 960);
  fixture.ranked = true;
  fixture.rankDetect = () => [tensor(.92, .82)];
  fixture.fresh = () => [Float32Array.of(.97).buffer];
  let calls = 0;
  fixture.verify = () => [Float32Array.of(++calls <= 2 ? .6 : .8).buffer];
  let agreed: number | undefined;
  const hit = await findInPhoto('photo', undefined, (entry) => { agreed = entry.agreement?.x; });
  assert.equal(agreed, .5);
  assert.equal(hit, undefined);
});

test('ranked comparison keeps the baseline even if another field experiment is set', async () => {
  setup(960, 960);
  fixture.ranked = fixture.trial = fixture.independent = true;
  fixture.detect = fixture.rankDetect = () => [tensor(.93)];
  fixture.verify = () => [Float32Array.of(.18).buffer];
  fixture.fresh = () => [Float32Array.of(.99).buffer];
  let calls = 0;
  fixture.field = () => { calls++; return [Float32Array.of(.99).buffer]; };
  assert.equal(await findInPhoto('photo'), undefined);
  assert.equal(calls, 0);
});

test('zoom windows overlap and cover both camera orientations with bounded inference cost', () => {
  for (const [w, h, count] of [[640, 640, 4], [3024, 4032, 20], [4032, 3024, 20], [8064, 6048, 20]]) {
    const windows = zoomWindows(w, h);
    assert.equal(windows.length, count);
    for (const { left, top, side } of windows) {
      assert.ok(left >= 0 && top >= 0 && left + side <= w && top + side <= h);
    }
    for (let y = 0; y < h; y += 61) {
      for (let x = 0; x < w; x += 61) {
        assert.ok(windows.some((p) => x >= p.left && y >= p.top && x < p.left + p.side && y < p.top + p.side));
      }
    }
  }
  assert.deepEqual(zoomWindows(100, 540), []);
});

// A 640px photo fits on one padded baseline tile. The first enlarged tile is
// 427px across. The second photograph shifts the patch 7 thumbnail pixels.
function pairFixture(shift = 7) {
  const runs = setup(640, 640);
  const photo = fixture.image;
  function exposure(dx: number) {
    return {
      ...photo,
      resizeAsync: (w: number, h: number) => {
        if (w !== 192 || h !== 192) return photo.resizeAsync(w, h);
        const buffer = new Uint8Array(w * h * 3);
        for (let i = 0; i < w * h; i++) {
          const x = (i % w) - dx;
          const y = Math.floor(i / w);
          const value = (x * y * 407 + x * 31 + y * 41) & 255;
          buffer.fill(value, i * 3, i * 3 + 3);
        }
        return { toRawPixelDataAsync: () => ({ buffer: buffer.buffer, pixelFormat: 'RGB', width: w, height: h }) };
      },
    };
  }
  fixture.image = exposure(0);
  fixture.other = exposure(shift);
  fixture.verify = () => { runs.verify++; return [new Float32Array([0.96]).buffer]; };
  return runs;
}

function centered(side: number, x = 0.5, y = 0.5) {
  const out = new Float32Array(tensor(0.8));
  out[0] = x;
  out[18900] = y;
  out[18900 * 2] = out[18900 * 3] = side;
  return out.buffer;
}

test('independent still classifier never inherits the old verdict, even when both trials are enabled', async () => {
  for (const mode of ['accept', 'reject', 'locked', 'error', 'no candidate']) {
    const runs = setup(960, 960);
    fixture.independent = fixture.trial = true;
    fixture.field = () => { throw new Error('legacy recovery must stay off'); };
    fixture.detect = () => [mode === 'no candidate' ? tensor(0.3) : centered(0.1)];
    let votes = 0;
    fixture.fresh = () => {
      votes++;
      const p = mode === 'error' ? NaN : mode === 'reject' ? 0.49 : votes % 2 ? 0.25 : 0.75;
      return [new Float32Array([p]).buffer];
    };
    if (mode === 'error') {
      await assert.rejects(findInPhoto('photo'), VerificationError);
    } else {
      const found = await findInPhoto('photo', mode === 'locked' ? { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } : undefined);
      assert.equal(!!found, mode === 'accept' || mode === 'locked', mode);
    }
    assert.equal(runs.verify, mode === 'locked' ? 2 : 0, mode);
    assert.equal(votes, mode === 'error' ? 4 : mode === 'locked' || mode === 'no candidate' ? 0 : 2, mode);
  }
});

test('experimental still recovery requires four votes and a matching closer view', async () => {
  for (const mode of ['pass', 'off', 'weak', 'lock', 'veto', 'nan', 'wrong', 'no zoom', 'old hit', 'missing']) {
    const runs = setup(960, 960);
    fixture.trial = mode !== 'off';
    let calls = 0;
    fixture.field = () => {
      calls++;
      if (mode === 'missing') throw new Error('no field model');
      const vote = mode === 'veto' && calls === 4 ? 0.49 : mode === 'nan' ? NaN : 0.7;
      return [new Float32Array([vote]).buffer];
    };
    fixture.verify = () => [new Float32Array([mode === 'old hit' ? 0.25 : mode === 'weak' ? 0.09 : 0.18]).buffer];
    fixture.detect = () => {
      const frame = ++runs.detect;
      return [frame === 1 ? centered(mode === 'no zoom' ? 0.5 : 0.1) : centered(1 / 3, mode === 'wrong' ? 0.9 : 0.5)];
    };
    const found = await findInPhoto('photo', mode === 'lock' ? { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } : undefined);
    assert.equal(!!found, mode === 'pass' || mode === 'old hit', mode);
    assert.equal(runs.detect, mode === 'pass' || mode === 'wrong' ? 2 : 1, mode);
    if (['old hit', 'off', 'lock', 'weak', 'no zoom'].includes(mode)) assert.equal(calls, 0, mode);
    if (mode === 'pass') assert.equal(calls, 4);
  }
});

test('a new zoom hint needs a registered second detection and both verifiers', async () => {
  for (const mode of ['pass', 'stationary', 'veto', 'wrong plant', 'failed second verifier', 'large close-up']) {
    const runs = pairFixture(mode === 'stationary' ? 0 : 7);
    fixture.detect = () => {
      const n = ++runs.detect;
      if (n === 3) return [centered(mode === 'large close-up' ? 0.4 : 0.1)];
      if (n === 7) return [centered(0.1, mode === 'wrong plant' ? 0.86 : 0.5)];
      return [tensor()];
    };
    fixture.verify = () => {
      const first = ++runs.verify <= 2;
      const reject = first ? mode === 'veto' : mode === 'failed second verifier';
      return [new Float32Array([reject ? 0.84 : 0.93]).buffer];
    };
    const result = await pairScan('first', 'second', () => {}, new AbortController().signal);
    assert.equal(result.incomplete, false);
    assert.equal(result.candidates.length, mode === 'pass' ? 1 : 0, mode);
    if (mode === 'large close-up') assert.equal(runs.verify, 0);
    if (mode === 'pass') {
      const box = result.candidates[0];
      assert.equal(box.x, 213.5 / 640);
      assert.ok(box.otherView);
      assert.ok(Math.abs(box.otherView.x - box.x - 7 / 192) < 1 / 640);
      assert.equal(box.otherView.width, box.width);
      assert.equal(runs.verify, 4);
    }
  }
});

test('the optional scan cannot replace a prior hit or reverse a veto at the same coordinates', async () => {
  for (const accepted of [true, false]) {
    const runs = pairFixture(0);
    fixture.detect = () => {
      const n = ++runs.detect;
      if (n === 1) {
        const ratio = 427 / 640 * 427 / 960; // original fractional position → padded 2/3-scale tile
        return [centered(0.125 * ratio, 0.5 * ratio, 0.5 * ratio)];
      }
      if (n === 2) return [centered(0.125 * 0.6)]; // same center, IoU only 0.36
      return [tensor()];
    };
    fixture.verify = () => { runs.verify++; return [new Float32Array([accepted ? 0.4 : 0.1]).buffer]; };
    const result = await pairScan('first', 'second', () => {}, new AbortController().signal);
    assert.equal(result.candidates.length, accepted ? 1 : 0);
    assert.equal(runs.verify, 2);
    if (accepted) assert.equal(result.candidates[0].otherView, undefined);
  }
});

test('comparison reports a partial check while retaining every original if the budget runs out', async () => {
  const runs = pairFixture(0);
  fixture.detect = () => {
    if (++runs.detect !== 1) return [tensor()];
    const out = new Float32Array(tensor(0.83, 0.8, 0.73));
    for (let i = 0; i < 3; i++) {
      out[i] = 0.10 + i * 0.12;
      out[18900 + i] = 0.22;
      out[2 * 18900 + i] = out[3 * 18900 + i] = 0.05;
      out[5 * 18900 + i] = 0.01;
    }
    return [out.buffer];
  };
  const result = await pairScan('first', 'second', () => {}, new AbortController().signal);
  assert.equal(result.incomplete, true);
  assert.equal(result.candidates.length, 3);
  assert.ok(result.candidates.every((c) => !c.otherView));
});

test('a zoom error preserves the standard result and cancellation stops extra inference', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const cancel of [true, false]) {
    const runs = pairFixture();
    const controller = new AbortController();
    fixture.detect = () => {
      if (++runs.detect === 1) return [centered(0.08, 0.2)];
      throw new Error('optional zoom failed');
    };
    const pending = pairScan('first', 'second', (step) => {
      if (cancel && step === 'zoom') controller.abort();
    }, controller.signal);
    if (cancel) {
      await assert.rejects(pending, /cancelled/);
      assert.equal(runs.detect, 1);
    } else {
      const result = await pending;
      assert.equal(result.incomplete, true);
      assert.equal(result.candidates.length, 1);
    }
  }
});

test('standard scan retains 1.0.10 scaling, thresholds and two-class selection', async () => {
  assert.equal(DETECTOR.decode.numAnchors, 18900);
  assert.equal(DETECTOR.inputSize, 960);
  const runs = setup();
  fixture.detect = () => [tensor(0.8, 0.34, 0.9)];
  const result = await wideScan('photo', () => {});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].x, 0.25);
  assert.equal(runs.savedWidth, 960);
  assert.equal(runs.verify, 2);
  assert.equal(result.incomplete, false);
  assert.equal((await findInPhoto('photo'))?.x, 0.25);
});

test('full-resolution retry maps a tile offset back to the original photo', async () => {
  const runs = setup(1920, 960);
  fixture.detect = () => [++runs.detect === 3 ? tensor(0.8) : tensor()];
  const result = await wideScan('photo', () => {}, 'detail');
  assert.equal(runs.detect, 3);
  assert.equal(runs.savedWidth, 1920);
  assert.equal(result.candidates[0].x, 0.625);
  assert.equal(result.candidates[0].width, 0.0625);
});

test('an empty 12 MP scan adds only one native tile, detail never repeats it', async () => {
  for (const [mode, total] of [['standard', 12], ['detail', 20]] as const) {
    const runs = setup(3024, 4032);
    const progress: number[] = [];
    const result = await wideScan('photo', (done, count) => {
      assert.equal(count, total);
      progress.push(done);
    }, mode);
    assert.deepEqual(progress, Array.from({ length: total + 1 }, (_, i) => i));
    assert.equal(runs.detect, mode === 'standard' ? total + 1 : total);
    assert.equal(runs.verify, 0);
    assert.deepEqual(result.candidates, []);
  }
});

test('standard misses can recover a verified small clover at the native tile offset', async () => {
  const runs = setup(3024, 4032);
  fixture.detect = () => [++runs.detect === 13 ? tensor(0.75) : tensor()];
  fixture.verify = () => { runs.verify++; return [new Float32Array([0.92]).buffer]; };
  const result = await wideScan('photo', () => {});
  assert.equal(runs.detect, 13);
  assert.equal(result.recovered, true);
  assert.equal(runs.verify, 2);
  assert.equal(result.candidates.length, 1);
  const box = result.candidates[0];
  assert.equal(box.x, (1032 + 240) / 3024);
  assert.equal(box.y, 0.5);
  assert.equal(box.width, 120 / 3024);
  assert.equal(box.height, 120 / 4032);
});

test('an optional center-tile error keeps the completed scan available for manual detail', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const runs = setup();
  fixture.detect = () => {
    if (++runs.detect === 2) throw new Error('unavailable');
    return [tensor()];
  };
  const result = await wideScan('photo', () => {});
  assert.equal(result.incomplete, true);
  assert.equal(result.recovered, false);
  assert.deepEqual(result.candidates, []);
  assert.equal(runs.savedWidth, 960);
});

test('extra inspection requires strong scores from BOTH models and skips padding', async () => {
  for (const [score, prob, width] of [[0.59, 0.99, 1440], [0.99, 0.84, 1440], [0.99, 0.99, 200]]) {
    const runs = setup(width, 1440);
    fixture.detect = () => [++runs.detect === 2 ? tensor(score) : tensor()];
    fixture.verify = () => [new Float32Array([prob]).buffer];
    assert.deepEqual((await wideScan('photo', () => {})).candidates, []);
    assert.equal(runs.detect, 2);
  }
});

test('existing candidates and verifier vetoes both stop the additional pass', async () => {
  for (const probability of [0.1, 0.3]) {
    const runs = setup();
    fixture.detect = () => [++runs.detect === 1 ? tensor(0.5) : tensor(0.99)];
    fixture.verify = () => [new Float32Array([probability]).buffer];
    const result = await wideScan('photo', () => {});
    assert.equal(runs.detect, 1);
    assert.deepEqual(result.candidates.map((c) => c.confidence), probability < 0.25 ? [] : [0.5]);
  }
});

test('a cancelled scan stops before the next inference', async () => {
  const runs = setup();
  const controller = new AbortController();
  await assert.rejects(wideScan('photo', () => controller.abort(), 'detail', controller.signal), /cancelled/);
  assert.equal(runs.detect, 0);
  assert.equal(runs.savedWidth, 0);
});

test('a normal negative verdict is never retried and a transient failure is retried once', async () => {
  let calls = 0;
  assert.equal(await verifyPair(async () => { calls++; return [0.1, 0.39]; }, 0.25), false);
  assert.equal(calls, 1);
  calls = 0;
  assert.equal(await verifyPair(async () => {
    if (++calls === 1) throw new Error('transient');
    return [0.1, 0.4];
  }, 0.25), true);
  assert.equal(calls, 2);
});

test('failed verification cannot become a find and other verified boxes survive', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const runs = setup();
  fixture.detect = () => [tensor(0.8)];
  fixture.verify = () => { runs.verify++; return [new Float32Array([NaN]).buffer]; };
  await assert.rejects(findInPhoto('photo'), VerificationError);
  await assert.rejects(wideScan('photo', () => {}), VerificationError);
  assert.equal(runs.savedWidth, 0);
  fixture.detect = () => [tensor(0.8, 0.6)];
  let calls = 0;
  fixture.verify = () => {
    if (++calls <= 2) throw new Error('unavailable');
    return [new Float32Array([0.9]).buffer];
  };
  const result = await wideScan('photo', () => {});
  assert.equal(result.incomplete, true);
  assert.deepEqual(result.candidates.map((c) => c.x), [0.5]);
});
