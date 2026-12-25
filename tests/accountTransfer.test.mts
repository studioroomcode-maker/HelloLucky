import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modules, device, fixture } from './helpers/journalFs.mts';
import { createFakeSharing } from './helpers/fakeSharing.mts';
test('HLB1 never imports login, precise sharing grants or untrusted ownership', async () => {
  const { portable } = modules(device().native)('src/backupValidation');
  const legacy = fixture();
  const clean = JSON.stringify(
    portable(
      JSON.stringify({
        ...legacy,
        session: { access_token: 'secret' },
        finds: [{ ...legacy.finds[0], sharedOwner: 'secret', sharedId: 'secret' }],
        settings: {
          journeyOwners: { chain: 'secret' },
          journeyFinds: { chain: 'a' },
          events: { secret: true },
          autoPublish: true,
          mapRules: 4,
        },
      }),
    ),
  );
  assert.doesNotMatch(clean, /secret|token|sharedId|mapRules|journey|autoPublish|events/);
});
test('two accounts keep pending work separate, with no token transfer interface', async () => {
  const fake = createFakeSharing({ owner: 'A', pins: [], objects: [] });
  const { sharing, journal } = fake.restart();
  await journal.loadStore();
  fake.setOnline(false);
  await sharing.unshareAll([]);
  fake.useUser('B');
  assert.equal(await sharing.pendingShares(), 0);
  assert.ok(!('importSession' in sharing) && !('exportSession' in sharing));
  await journal.replaceJournal(JSON.stringify(fixture('b')), fake.stagePhoto('b.jpg'));
  assert.equal(await sharing.currentUserId(), 'B');
  assert.equal(journal.getSettings().autoPublish, false);
  fake.useUser('A');
  assert.equal(await sharing.pendingShares(), 1);
});
