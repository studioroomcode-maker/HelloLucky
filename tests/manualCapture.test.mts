import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device, modules } from './helpers/journalFs.mts';
test('private capture saves one original without crop, AI credit or map grant', async () => {
  const d = device();
  const file = 'file:///cache/camera.jpg';
  d.disk.set(file, 'manual');
  let crops = 0;
  const load = modules({
    ...d.native,
    './cloverCrop': {
      cropClover: () => {
        crops++;
      },
    },
    './location': { captureLocation: async () => null },
  });
  const journal = load('src/services/findsStore');
  await journal.loadStore();
  const capture = load('src/services/capture');
  const [a, b] = await Promise.all([
    capture.saveCapture(file, false, { x: 0.5, y: 0.5, width: 0.2, height: 0.2 }),
    capture.saveCapture(file, false),
  ]);
  assert.equal(a, b);
  const restarted = d.store();
  await restarted.loadStore();
  const f = restarted.getFind(a);
  assert.equal(f.privateOnly, true);
  assert.equal(f.aiDetected, false);
  assert.equal(f.cloverBox, undefined);
  assert.equal(f.sharedId, undefined);
  assert.equal(crops, 0);
  assert.equal(restarted.journalSnapshot().finds.length, 2);
  assert.equal(d.disk.get(f.photoUri), 'manual');
});
