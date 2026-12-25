// Cross-check Metro's per-platform manifest against the files it actually exported.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const dir = resolve(process.argv[2]);
function asset(path) {
  const full = resolve(dir, path);
  assert.ok(full.startsWith(dir + sep));
  return readFileSync(full);
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const expected = ['clover.tflite', 'clover_verifier.tflite']
  .map((name) => hash(readFileSync('assets/model/' + name)))
  .sort();
const manifest = JSON.parse(asset('metadata.json'));
for (const platform of ['android', 'ios']) {
  const { assets, bundle } = manifest.fileMetadata[platform];
  const models = assets
    .filter((row) => row.ext === 'tflite')
    .map((row) => hash(asset(row.path)))
    .sort();
  assert.deepEqual(models, expected);
  // src/config/experiments.ts puts this text in the bundle only when the field-test flag is on.
  assert.ok(!asset(bundle).includes('CLOVER_ZOOM_FIELD_BUILD'), platform + ': field-test zoom flag is on');
  console.log(JSON.stringify({ platform, bundle_sha256: hash(asset(bundle)), models, match: true }));
}
