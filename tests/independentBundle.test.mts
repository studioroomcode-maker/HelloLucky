import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';

test('Metro includes an independent verifier only for a named local development trial', () => {
  const load = createRequire(import.meta.url);
  const config = load.resolve('../metro.config.js');
  const original = process.env.HELLOLUCKY_VERIFIER;
  const fallback = () => 'default';
  const context = {
    dev: true,
    originModulePath: resolve('src/services/detector/model.ts'),
    resolveRequest: fallback,
  };
  try {
    for (const trial of ['mobile_real', 'b0_real', 'fresh_b0_32', 'ranked_small', '../other', '']) {
      process.env.HELLOLUCKY_VERIFIER = trial;
      delete load.cache[config];
      const resolver = load(config).resolver.resolveRequest ?? fallback;
      const moduleName = './independentAsset';
      const result = resolver(context, moduleName, 'android');
      if (trial && !trial.startsWith('.')) {
        assert.deepEqual(result, {
          type: 'assetFiles',
          filePaths: [resolve('training/work/field_round1', trial === 'ranked_small' ? 'fresh_b0_32' : trial, 'clover_verifier.tflite')],
        });
      } else {
        assert.equal(result, 'default');
      }
      assert.equal(resolver({ ...context, dev: false }, moduleName, 'android'), 'default');
      assert.deepEqual(resolver(context, './rankedDetectorAsset', 'android'), trial === 'ranked_small'
        ? { type: 'assetFiles', filePaths: [resolve('training/work/round2/small_field/detector.tflite')] }
        : 'default');
      assert.equal(resolver({ ...context, dev: false }, './rankedDetectorAsset', 'android'), 'default');
      assert.equal(resolver({ ...context, originModulePath: resolve('app/scan.tsx') }, moduleName, 'ios'), 'default');
      assert.equal(resolver(context, './other', 'android'), 'default');
    }
  } finally {
    delete load.cache[config];
    if (original === undefined) delete process.env.HELLOLUCKY_VERIFIER;
    else process.env.HELLOLUCKY_VERIFIER = original;
  }
});
