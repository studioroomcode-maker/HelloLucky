import assert from 'node:assert/strict';
import { bootstrap, migration, sql, id, owner, other, recipient, photo } from './qa_fixture.mjs';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const { PGlite } = await import(process.env.HELLOLUCKY_PGLITE_ENTRY
  ? pathToFileURL(process.env.HELLOLUCKY_PGLITE_ENTRY).href : '@electric-sql/pglite');

async function fixture() {
  const db = new PGlite();
  await bootstrap(db);

  async function as(user, statement, arguments_) {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user ?? '']);
    await db.exec(`set role ${user ? 'authenticated' : 'anon'}`);
    try {
      return (await db.query(statement, arguments_)).rows;
    } finally {
      await db.exec('reset role');
    }
  }

  async function pin(number, user = owner, hasPhoto = true, hidden = false) {
    const pinId = id(number);
    await db.query(`insert into shared_finds (id, user_id, latitude, longitude, found_at, created_at, has_photo, hidden)
      values ($1,$2,0,0,now(),now() - interval '2 days',$3,$4)`, [pinId, user, hasPhoto, hidden]);
    if (hasPhoto) await object(photo(pinId, user));
    return pinId;
  }

  async function object(path) {
    await db.query(`insert into storage.objects (bucket_id, name) values ('clovers', $1)`, [path]);
    return path;
  }

  async function letter(number, path, user = owner) {
    const letterId = id(number);
    await db.query(`insert into lucky_letters (id, sender, recipient, message_key, card_key, delivered_at, photo)
      values ($1,$2,$3,1,1,now(),$4)`, [letterId, user, recipient, path]);
    return letterId;
  }

  const withdraw = async (user, operation, pinId = null, account = user) => (await as(user,
    'select withdraw_map_pins($1,$2,$3) as result', [account, operation, pinId]))[0].result;
  const confirm = async (user, operation) => (await as(user,
    'select confirm_map_pin_withdrawal($1,$2) as result', [user, operation]))[0].result;
  // The production client uses Storage API. This DELETE exercises the PostgreSQL part of its policy in memory.
  const remove = (user, paths) => as(user,
    `delete from storage.objects where bucket_id = 'clovers' and name = any($1) returning name`, [paths]);

  return { db, as, pin, object, letter, withdraw, confirm, remove };
}

test('R5 · legacy bulk delete protects letters, relays, reports, mixed and unknown paths', async () => {
  const { db, as, pin, object, letter, remove } = await fixture();
  try {
    await db.exec(sql('migrations/20261031_security_hardening.sql'));
    const legacy = await pin(10, owner, true, true);
    const mixed = await pin(11);
    const protectedLetter = await object(photo(id(12)));
    const unknown = await object(photo(id(13)));
    const otherPin = await pin(14, other);
    await letter(15, photo(mixed));
    await letter(16, protectedLetter);
    await letter(17, protectedLetter, other);
    await db.exec(sql(migration));

    const reported = await pin(18);
    const report = await letter(19, photo(reported));
    await as(recipient, 'select report_letter($1)', [report]);
    assert.equal((await db.query('select photo from lucky_letters where id = $1', [report])).rows[0].photo, null);
    await db.exec(sql(migration));
    await as(owner, 'delete from shared_finds where user_id = $1', [owner]);
    const protectedPaths = [photo(mixed), protectedLetter, unknown, photo(otherPin, other), photo(reported)];
    assert.deepEqual(await remove(owner, [photo(legacy), ...protectedPaths]), [{ name: photo(legacy) }]);
    assert.deepEqual((await db.query('select name from storage.objects order by name')).rows.map(({ name }) => name), protectedPaths.sort());
    assert.equal((await db.query('select count(*)::int n from lucky_letters where photo = $1', [protectedLetter])).rows[0].n, 2);
  } finally {
    await db.close();
  }
});

test('R5 · historical reports whose paths were erased keep unprovable media', async () => {
  const { db, as, pin, letter, withdraw, confirm, remove } = await fixture();
  try {
    const legacy = await pin(20);
    const report = await letter(21, photo(legacy));
    await as(recipient, 'select report_letter($1)', [report]);
    await db.exec(sql(migration));
    assert.deepEqual(await withdraw(owner, id(22), legacy), { matched: true, paths: [] });
    assert.deepEqual(await confirm(owner, id(22)), { complete: true, pendingPaths: [] });
    assert.deepEqual(await remove(owner, [photo(legacy)]), []);
    assert.equal((await db.query('select count(*)::int n from storage.objects')).rows[0].n, 1);
  } finally {
    await db.close();
  }
});

test('R5 · fresh install withdrawal receipts fix the target set and require owner and object confirmation', async () => {
  const { db, as, pin, letter, withdraw, confirm, remove } = await fixture();
  try {
    await db.exec(sql(migration));
    const target = await pin(30);
    const withoutPhoto = await pin(31, owner, false);
    const otherPin = await pin(32, other);
    const operation = id(33);
    await assert.rejects(withdraw(other, operation, target, owner), /withdrawal_session_mismatch/);
    await assert.rejects(withdraw(null, operation, target, owner), /permission denied/);
    assert.deepEqual(await withdraw(other, operation, target), { matched: false, paths: [] });
    assert.equal((await confirm(other, operation)).complete, false);
    assert.deepEqual(await withdraw(owner, operation), { matched: true, paths: [photo(target)] });
    assert.deepEqual(await confirm(owner, operation), { complete: false, pendingPaths: [photo(target)] });
    await assert.rejects(letter(34, photo(target)), /retired_clover_media/);
    await assert.rejects(withdraw(owner, operation, withoutPhoto), /withdrawal_operation_mismatch/);
    await assert.rejects(pin(30), /retired_map_pin/);
    assert.deepEqual(await remove(other, [photo(target)]), []);
    const newer = await pin(35);
    assert.deepEqual(await withdraw(owner, operation), { matched: true, paths: [photo(target)] });
    assert.deepEqual(await remove(owner, [photo(target), photo(otherPin, other), photo(newer)]), [{ name: photo(target) }]);
    assert.deepEqual(await confirm(owner, operation), { complete: true, pendingPaths: [] });
    assert.deepEqual(await withdraw(owner, id(36), withoutPhoto), { matched: true, paths: [] });
    assert.deepEqual(await withdraw(owner, operation), { matched: true, paths: [photo(target)] });
    await assert.rejects(as(owner, `insert into storage.objects (bucket_id, name) values ('clovers', $1)`, [photo(target)]), /row-level security/);
    assert.deepEqual((await db.query('select id from shared_finds order by id')).rows.map(({ id: pinId }) => pinId), [otherPin, newer]);
  } finally {
    await db.close();
  }
});

test('05 · prepared map posts replay once and cancelled IDs cannot be republished', async () => {
  const { db, as, withdraw, confirm, remove } = await fixture();
  const prepare = (actor, op, pinId, hasPhoto = true, account = actor) => as(actor,
    'select prepare_map_pin($1,$2,$3,$4) id', [op, pinId, hasPhoto, account]);
  const publish = (actor, op, pinId, hasPhoto = true, place = 'Test city') => as(actor,
    `select publish_map_pin($1,$2,0,0,$3,'2026-12-20T00:00:00Z',$4) id`, [op, pinId, place, hasPhoto]);
  const cancel = (actor, op, pinId, account = actor) => as(actor,
    'select cancel_map_post($1,$2,$3) id', [account, op, pinId]);
  const upload = (path) => as(owner, `insert into storage.objects (bucket_id, name) values ('clovers', $1)`, [path]);
  try {
    await db.exec(sql(migration));
    await db.exec(sql('migrations/20261221_map_post_receipts.sql'));
    const [op, pinId, withdrawal, nextOp, nextPin, pendingOp, pendingPin] = [100, 101, 102, 103, 104, 105, 106].map(id);
    await assert.rejects(prepare(other, op, pinId, true, owner), /map_post_session_mismatch/);
    assert.deepEqual(await prepare(owner, op, pinId), [{ id: pinId }]);
    await assert.rejects(publish(other, op, pinId), /map_post_preparation_missing/);
    await assert.rejects(publish(owner, op, pinId), /map_pin_photo_missing/);
    await upload(photo(pinId));
    assert.deepEqual(await publish(owner, op, pinId), [{ id: pinId }]);
    assert.deepEqual(await publish(owner, op, pinId), [{ id: pinId }]);
    await assert.rejects(publish(owner, op, pinId, true, 'Different city'), /map_post_operation_mismatch/);
    assert.equal((await db.query('select count(*)::int n from shared_finds')).rows[0].n, 1);

    await assert.rejects(cancel(other, op, pinId, owner), /withdrawal_session_mismatch/);
    await assert.rejects(cancel(owner, nextOp, pinId), /map_post_operation_mismatch/);
    await cancel(owner, op, pinId);
    await cancel(owner, op, pinId);
    await assert.rejects(publish(owner, op, pinId), /retired_map_pin/);
    assert.deepEqual(await withdraw(owner, withdrawal, pinId), { matched: true, paths: [photo(pinId)] });
    await remove(owner, [photo(pinId)]);
    assert.deepEqual(await confirm(owner, withdrawal), { complete: true, pendingPaths: [] });
    await assert.rejects(upload(photo(pinId)), /row-level security/);

    await cancel(owner, nextOp, nextPin);
    await assert.rejects(prepare(owner, nextOp, nextPin, false), /retired_map_pin/);
    await assert.rejects(publish(owner, nextOp, nextPin, false), /retired_map_pin/);
    assert.deepEqual(await withdraw(owner, id(107), nextPin), { matched: true, paths: [] });

    await prepare(owner, pendingOp, pendingPin);
    await upload(photo(pendingPin));
    await cancel(owner, pendingOp, pendingPin);
    assert.deepEqual(await withdraw(owner, id(108), pendingPin), { matched: true, paths: [photo(pendingPin)] });
    await assert.rejects(publish(owner, pendingOp, pendingPin), /retired_map_pin/);
    assert.equal((await db.query('select count(*)::int n from shared_finds')).rows[0].n, 0);
  } finally {
    await db.close();
  }
});

test('07 · duplicate sends resolve the original receipt before rate and relay checks', async () => {
  const { db, as } = await fixture();
  const send = (actor, op, message = 1, parent = null, account = actor) => as(actor,
    `select send_lucky_letter_once($1,$2::smallint,1::smallint,'Test city',p_parent => $3,p_owner_id => $4) id`,
    [op, message, parent, account]);
  const receipt = (actor, op, account = actor) => as(actor,
    'select get_lucky_letter_send_receipt($1,$2) id', [op, account]);
  try {
    await db.exec(sql(migration));
    await db.exec(sql('migrations/20261222_letter_operation_receipts.sql'));
    const op = id(200);
    await assert.rejects(send(other, op, 1, null, owner), /letter_send_session_mismatch/);
    assert.deepEqual(await receipt(owner, op), [{ id: null }]);
    const [simultaneous] = await as(owner, `select
      send_lucky_letter_once($1,1::smallint,1::smallint,'Test city',p_owner_id => $2) as first_receipt,
      send_lucky_letter_once($1,1::smallint,1::smallint,'Test city',p_owner_id => $2) as second_receipt`, [op, owner]);
    const root = simultaneous.first_receipt;
    assert.equal(simultaneous.second_receipt, root);
    assert.deepEqual(await receipt(owner, op), [{ id: root }]);
    assert.deepEqual(await receipt(other, op), [{ id: null }]);
    for (let index = 201; index <= 204; index++) await send(owner, id(index));
    await assert.rejects(send(owner, id(205)), /rate_limit/);
    assert.deepEqual(await send(owner, op), [{ id: root }]);
    await assert.rejects(send(owner, op, 2), /letter_send_operation_mismatch/);
    assert.equal((await db.query('select count(*)::int n from lucky_letters where sender = $1', [owner])).rows[0].n, 5);

    await db.query('update lucky_letters set recipient = $1, delivered_at = now() where id = $2', [recipient, root]);
    const relay = (await send(recipient, op, 1, root))[0].id;
    assert.deepEqual(await send(recipient, op, 1, root), [{ id: relay }]);
    assert.deepEqual((await db.query('select chain from lucky_letters where id = $1', [relay])).rows, [{ chain: root }]);
    assert.equal((await db.query('select count(*)::int n from lucky_letters where sender = $1', [recipient])).rows[0].n, 1);
    assert.equal((await as(other, `select send_lucky_letter(1::smallint,1::smallint,'Test city') id`)).length, 1);
  } finally {
    await db.close();
  }
});

test('07 · thanks are recoverable before ack and only the sender can acknowledge them', async () => {
  const { db, as, letter } = await fixture();
  try {
    await db.exec(sql('migrations/20261222_letter_operation_receipts.sql'));
    const [first, second, otherLetter] = await Promise.all([letter(211, null), letter(212, null), letter(213, null, other)]);
    await db.query(`update lucky_letters set thanked_at = now(), thanks_key = 2 where id = any($1)`, [[first, second, otherLetter]]);
    const list = (actor) => as(actor, 'select letter from list_my_thanks() order by letter');
    const ack = (actor, ids) => as(actor, 'select ack_my_thanks($1)', [ids]);
    assert.deepEqual(await list(owner), [{ letter: first }, { letter: second }]);
    assert.deepEqual(await list(owner), [{ letter: first }, { letter: second }]);
    await ack(other, [first]);
    await ack(owner, [first, otherLetter]);
    const seen = (await db.query('select thanks_seen_at from lucky_letters where id=$1', [first])).rows[0].thanks_seen_at;
    await ack(owner, [first]);
    assert.deepEqual((await db.query('select thanks_seen_at from lucky_letters where id=$1', [first])).rows[0].thanks_seen_at, seen);
    assert.deepEqual(await list(owner), [{ letter: second }]);
    assert.deepEqual(await list(other), [{ letter: otherLetter }]);
    assert.deepEqual(await as(owner, 'select letter from my_thanks()'), [{ letter: second }]);
    assert.deepEqual(await list(owner), []);
  } finally {
    await db.close();
  }
});
