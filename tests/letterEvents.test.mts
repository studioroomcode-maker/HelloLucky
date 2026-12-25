import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSharing } from './helpers/fakeSharing.mts';
test('homecoming and thanks deduplicate and acknowledge only committed events', async () => {
  const fake = createFakeSharing({ owner: 'user', pins: [], objects: [] });
  const { journal, sharing } = fake.restart();
  await journal.loadStore();
  const l = {
    owner: 'user',
    generation: journal.journalGeneration(),
    id: 'l',
    homecoming: true,
    card_key: 1,
    message_key: 1,
    hops: 1,
    route: [],
    origin: null,
    delivered_at: null,
  };
  await Promise.all([
    sharing.openLetter(l),
    sharing.openLetter(l),
    sharing.thankLetter(l, 1),
    sharing.thankLetter(l, 1),
  ]);
  assert.equal(journal.getSettings().homecomings, 1);
  assert.equal(journal.getSettings().receivedLuck, 1);
  assert.equal(journal.getSettings().thanksGiven, 1);
  fake.local.interrupt((op) => {
    if (op === 'write') throw Error('disk full');
  });
  await assert.rejects(sharing.myThanks());
  assert.ok(!fake.requests.some((r) => r.operation === 'ack_my_thanks'));
  fake.local.interrupt();
  assert.equal((await sharing.myThanks()).length, 1);
  assert.equal((await sharing.myThanks()).length, 0);
  assert.equal(journal.getSettings().thanksGot, 1);
  fake.useUser('other');
  await assert.rejects(sharing.openLetter(l));
});
test('an acknowledged thank-you survives termination until the popup is closed', async () => {
  const fake = createFakeSharing({ owner: 'user', pins: [], objects: [] });
  const first = fake.restart();
  await first.journal.loadStore();
  assert.equal((await first.sharing.myThanks()).length, 1);
  const next = fake.restart();
  await next.journal.loadStore();
  const news = await next.sharing.myThanks();
  assert.equal(news.length, 1);
  assert.equal(next.journal.getSettings().thanksGot, 1);
  await next.sharing.dismissThanks(news[0]);
  const last = fake.restart();
  await last.journal.loadStore();
  assert.equal((await last.sharing.myThanks()).length, 0);
  assert.equal(last.journal.getSettings().thanksGot, 1);
});
