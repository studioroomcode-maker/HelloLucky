import { earnedBadges } from '../src/badges.ts';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { device } from '../tests/helpers/journalFs.mts';

for (const size of [100, 1000, 5000]) {
  const local = device();
  const finds = Array.from({ length: size }, (_, i) => ({
    id: 'item-' + i,
    photoUri: 'file:///doc/finds/item-' + i + '.jpg',
    aiDetected: i % 2 === 0,
    note: '',
    latitude: 36 + (i % 65) * 0.00032,
    longitude: 127 + (i % 29) * 0.00055,
    createdAt: new Date(Date.UTC(2025, 0, 1) + i * 6000000).toISOString(),
  }));
  for (const find of finds) local.disk.set(find.photoUri, 'sample');
  local.disk.set(local.main, JSON.stringify({ version: 1, settings: {}, finds }));
  const store = local.store();
  const start = performance.now();
  await store.loadStore();
  const opened = performance.now();
  const badges = earnedBadges(finds, { sentLuck: 0, receivedLuck: 0, fortunes: 50 });
  const end = performance.now();
  await store.updateFind('item-0', { note: 'updated' });
  console.log(
    JSON.stringify({
      size,
      open_ms: opened - start,
      badges_ms: end - opened,
      write_ms: performance.now() - end,
      badgeCount: badges.size,
      sha256: createHash('sha256')
        .update(JSON.stringify([...badges].sort()))
        .digest('hex'),
    }),
  );
}
