import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// EAS runs this check for internal field-test builds (profile "preview") as well.
if (process.env.EXPO_PUBLIC_CLOVER_ZOOM && process.env.EAS_BUILD_PROFILE !== 'preview') {
  throw Error('EXPO_PUBLIC_CLOVER_ZOOM must not be set for a release');
}

const hashes = {
  'clover_verifier.tflite': '2792d2cccd1f39ab3054ab1894298b2e101228c823fea5113dc379ba13ae56a8',
  'clover.tflite': '79fd4198cdb4c7a7c89c1fe02893b879da18c1374c35efd48b58157e054178c9',
};
for (const [name, expected] of Object.entries(hashes)) {
  const digest = createHash('sha256')
    .update(readFileSync('assets/model/' + name))
    .digest('hex');
  if (digest !== expected) throw Error('Unapproved model ' + name);
  console.log(name, digest);
}
const result = spawnSync(process.execPath, ['scripts/make_privacy_html.mts', '--check'], { stdio: 'inherit' });
if (result.status !== 0) process.exit(1);
