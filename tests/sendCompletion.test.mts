import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSharing } from './helpers/fakeSharing.mts';
import { fixture } from './helpers/journalFs.mts';
const start = async () => {
  const fake = createFakeSharing({ owner: 'a', finds: fixture().finds, pins: [], objects: [] });
  const { journal, sharing } = fake.restart();
  await journal.loadStore();
  await journal.updateSettings({ nickname: 3 });
  return { fake, journal, sharing };
};
test('R4 double tap, normal edits and journey commit as one', async () => {
  const { fake, journal, sharing } = await start();
  const send = () => sharing.sendLuckyLetter(1, 2, undefined, undefined, 'a');
  const [first, second] = await Promise.allSettled([
    send(),
    send(),
    journal.updateFind('a', { note: 'book', city: 'town' }),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  const restart = fake.restart().journal;
  await restart.loadStore();
  assert.equal(fake.letters.size, 1);
  assert.equal(restart.getFind('a')?.note, 'book');
  assert.equal(restart.getFind('a')?.luckSent, true);
  assert.equal(restart.getSettings().sentLuck, 1);
  assert.equal(restart.getSettings().journeyFinds[[...fake.letters.values()][0]], 'a');
});
test('server success before local disk error is recovered by receipt on startup, no second send', async () => {
  const { fake, sharing } = await start();
  fake.beforeRequest((r) => {
    if (r.operation === 'send_lucky_letter_once')
      fake.local.interrupt((op, p) => {
        if (op === 'write' && p.includes('journal.')) throw Error('disk full');
      });
  });
  await assert.rejects(sharing.sendLuckyLetter(1, 2, undefined, undefined, 'a'), /sent_pending/);
  fake.local.interrupt();
  const next = fake.restart();
  await next.journal.loadStore();
  await next.sharing.retryDeliveries();
  await next.sharing.retryDeliveries();
  assert.equal(next.journal.getSettings().sentLuck, 1);
  assert.equal(fake.requests.filter((r) => r.operation === 'send_lucky_letter_once').length, 1);
});
test('friend cancellation, success and no journey', async () => {
  const { sharing, journal } = await start();
  await sharing.shareWithFriend('a', async () => false);
  assert.equal(journal.getSettings().sentLuck, 0);
  await sharing.shareWithFriend('a', async () => true);
  assert.deepEqual(journal.getSettings().journeyFinds, {});
  assert.equal(journal.getSettings().sentLuck, 1);
  await assert.rejects(sharing.shareWithFriend('a', async () => true));
});
test('confirmed rate rejection with no receipt allows a different card', async () => {
  const { fake, sharing } = await start();
  fake.beforeRequest((r) => {
    if (r.operation === 'send_lucky_letter_once') throw Error('rate_limit');
  });
  await assert.rejects(sharing.sendLuckyLetter(1, 2, undefined, undefined, 'a'), /rate_limit/);
  fake.beforeRequest(undefined);
  await sharing.sendLuckyLetter(3, 4, undefined, undefined, 'a');
  assert.equal(fake.letters.size, 1);
});
