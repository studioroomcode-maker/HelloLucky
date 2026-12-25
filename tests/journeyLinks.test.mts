import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedJourneys } from '../src/services/journeyLinks.ts';
import { device } from './helpers/journalFs.mts';
test('open verified journeys newest first without crossing owner or private record boundaries', async () => {
  const store = device().store();
  await store.loadStore();
  const f = store.getFind('a');
  const settings = {
    ...store.getSettings(),
    journeyFinds: { one: 'a', two: 'a', three: 'a', foreign: 'a', 'sample-1': 'a' },
    journeyOwners: { one: 'A', two: 'A', three: 'A', foreign: 'B', 'sample-1': 'A' },
  };
  const rows = Object.keys(settings.journeyFinds).map((chain, i) => ({
    chain,
    updated_at: String(i),
    came_home: false,
    started_by_me: chain !== 'three',
  }));
  assert.deepEqual(
    linkedJourneys(f, 'A', settings, rows).map((j) => j.chain),
    ['two', 'one'],
  );
  assert.equal(linkedJourneys(f, undefined, settings, rows).length, 0);
  assert.equal(linkedJourneys({ ...f, privateOnly: true }, 'A', settings, rows).length, 0);
  assert.equal(linkedJourneys(f, 'A', settings, []).length, 0);
});
