import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { bootstrap, migration, sql, id, owner, other, recipient, photo } from './qa_fixture.mjs';
import { startCluster } from './local_postgres.mjs';

const delta = [migration, 'migrations/20261221_map_post_receipts.sql', 'migrations/20261222_letter_operation_receipts.sql'];
const one = async (db, text, args) => (await db.query(text, args)).rows[0]?.result;
const prepare = (db, op, pin, image = true) => one(db, 'select prepare_map_pin($1,$2,$3,$4) result', [op,pin,image,owner]);
const publish = (db, op, pin, image = true) => one(db,
  "select publish_map_pin($1,$2,1,2,'QA','2026-12-20 00:00:00Z',$3) result", [op,pin,image]);
const cancel = (db, op, pin) => one(db, 'select cancel_map_post($1,$2,$3) result', [owner,op,pin]);
const withdraw = (db, op, pin=null) => one(db, 'select withdraw_map_pins($1,$2,$3) result', [owner,op,pin]);
const confirm = (db, op) => one(db, 'select confirm_map_pin_withdrawal($1,$2) result', [owner,op]);
const upload = (db, pin) => db.query("insert into storage.objects (bucket_id,name) values ('clovers',$1)", [photo(pin)]);
const remove = (db, paths) => db.query("delete from storage.objects where bucket_id='clovers' and name=any($1) returning name", [paths]);
const send = (db, op) => one(db, 'select send_lucky_letter_once($1,1::smallint,1::smallint,null,p_owner_id=>$2) result', [op, owner]);

// Require a real blocking relationship, not just two promises that might have run sequentially.
async function overlap(admin, first, second, before, after, rollback=false) {
  await first.query('begin');
  let pending;
  try {
    const result = await before();
    pending = after();
    pending.catch(()=>{});
    let blocked = false;
    for (let i=0; i<100; i++) {
      if (await one(admin,'select $1::int = any(pg_blocking_pids($2)) result', [first.processID, second.processID])) {
        blocked=true;
        break;
      }
      await sleep(20);
    }
    assert.ok(blocked,'second backend must wait for the first transaction');
    await first.query(rollback?'rollback':'commit');
    return [result, await pending];
  } finally {
    await first.query('rollback');
    await pending?.catch(()=>{});
  }
}

test('local PostgreSQL only, no external service or user session', {timeout:420000}, async t => {
  const {connect} = await startCluster(t);
  const controller = await connect();
  t.diagnostic('PostgreSQL '+(await one(controller,"select current_setting('server_version') result")));
  for (const upgrade of [false,true]) {
    const database = upgrade ? 'qa_upgrade' : 'qa_fresh';
    await controller.query('create database '+database);
    const admin = await connect(database);
    await bootstrap({exec: text=>admin.query(text)}, {createRoles: !upgrade});
    if (upgrade) await admin.query(sql('migrations/20261031_security_hardening.sql'));
    const login = async user => {
      const db = await connect(database);
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
      await db.query('set role authenticated');
      return db;
    };
    const [a,b,c] = await Promise.all([login(owner), login(owner), login(other)]);
    const pin = id(10), mixed = id(11), unknown = id(12);
    const oldRows = async () => {
      await admin.query(`insert into shared_finds (id,user_id,latitude,longitude,found_at,created_at,has_photo)
        select unnest($1::uuid[]),$2,0,0,now(),now()-interval '3 days',true`, [[pin,mixed],owner]);
      for (const p of [pin,mixed,unknown]) await upload(admin,p);
      await admin.query(`insert into lucky_letters(id,sender,recipient,message_key,card_key,delivered_at,photo)
        values ($1,$2,$3,1,1,now(),$4)`, [id(13),owner,recipient,photo(mixed)]);
    };
    if (upgrade) await oldRows();
    for (const file of [...delta,...delta]) await admin.query(sql(file));
    if (!upgrade) await oldRows();
    const check = (label, fn) => t.test(database+' '+label, fn);
    await check('legacy bulk delete retains mixed, unknown and other account files', async()=>{
      await a.query('delete from shared_finds where user_id=$1',[owner]);
      const paths = [pin,mixed,unknown].map(p=>photo(p));
      assert.equal((await remove(c,paths)).rowCount,0);
      assert.deepEqual((await remove(a,paths)).rows,[{name:photo(pin)}]);
      assert.equal(await one(admin,'select count(*)::int result from storage.objects'),2);
    });
    await check('concurrent send retries and a lost response give one receipt',async()=>{
      const op=id(22);
      const [letter,repeat] = await overlap(admin,a,b,()=>send(a,op),()=>send(b,op));
      assert.equal(letter,repeat);
      assert.ok(letter);
      assert.equal(await one(admin,'select count(*)::int result from lucky_letters where id=$1',[letter]),1);
      assert.equal(await one(a,'select get_lucky_letter_send_receipt($1,$2) result',[op,owner]),letter);
      await assert.rejects(send(c,op),/letter_send_session_mismatch/);
      await admin.query('update lucky_letters set thanked_at=now(),thanks_key=2 where id=$1',[letter]);
      const ack = db=>db.query('select ack_my_thanks($1)',[[letter]]);
      await ack(c);
      assert.equal(await one(b,'select letter result from list_my_thanks()'),letter);
      await overlap(admin,a,b,()=>ack(a),()=>ack(b));
      assert.equal(await one(a,'select letter result from list_my_thanks()'),undefined);
    });
    await check('rolled back sender makes way for exactly one retry',async()=>{
      const op=id(23);
      const [abandoned,letter] = await overlap(admin,a,b,()=>send(a,op),()=>send(b,op),true);
      assert.notEqual(abandoned,letter);
      assert.equal(await one(admin,'select count(*)::int result from lucky_letters where id=any($1)',[[abandoned,letter]]),1);
    });
    await check('cancel waits for actual upload transaction, deletion resumes from original receipt',async()=>{
      const op=id(30),p=id(31),w=id(32);
      await prepare(a,op,p);
      await overlap(admin,a,b,()=>upload(a,p),()=>cancel(b,op,p));
      const receipt=await withdraw(a,w,p);
      assert.deepEqual(receipt,{matched:true,paths:[photo(p)]});
      assert.equal((await confirm(b,w)).complete,false);
      await assert.rejects(confirm(c,w),/withdrawal_session_mismatch/);
      assert.equal((await remove(c,receipt.paths)).rowCount,0);
      assert.equal((await remove(b,receipt.paths)).rowCount,1);
      assert.equal((await confirm(a,w)).complete,true);
      await assert.rejects(upload(a,p),/row-level security/);
    });
    await check('late upload blocked when cancellation commits first',async()=>{
      const op=id(40),p=id(41);
      await prepare(a,op,p);
      await assert.rejects(overlap(admin,a,b,()=>cancel(a,op,p),()=>upload(b,p)),/row-level security/);
      assert.equal(await one(admin,'select count(*)::int result from storage.objects where name=$1',[photo(p)]),0);
    });
    await check('publish races with withdrawal, retry keeps subsequent pin',async()=>{
      const op=id(50),p=id(51),w=id(52);
      await prepare(a,op,p,false);
      const [,receipt]=await overlap(admin,a,b,()=>publish(a,op,p,false),()=>withdraw(b,w));
      await assert.rejects(publish(a,op,p,false),/retired_map_pin/);
      const later=id(53), next=id(54);
      await prepare(a,later,next,false);
      await publish(a,later,next,false);
      assert.deepEqual(await withdraw(b,w),receipt);
      assert.equal(await one(admin,'select id result from shared_finds'),next);
      await assert.rejects(withdraw(c,w),/withdrawal_session_mismatch/);
    });
    await check('letter attachment and retirement serialize in both orders',async()=>{
      const makePin = async p=>{
        await admin.query(`insert into shared_finds(id,user_id,latitude,longitude,found_at,created_at,has_photo)
          values ($1,$2,1,2,now(),now()-interval '2 days',true)`,[p,owner]);
        await upload(admin,p);
      };
      const attach = (p,letter)=>admin.query(`insert into lucky_letters(id,sender,recipient,message_key,card_key,delivered_at,photo)
        values ($1,$2,$3,1,1,now(),$4)`,[letter,owner,recipient,photo(p)]);
      const monitor=await connect(database);
      try {
        const protectedPin=id(70),retiringPin=id(71);
        await makePin(protectedPin);
        const [,ticket]=await overlap(monitor,admin,a,()=>attach(protectedPin,id(72)),()=>withdraw(a,id(73),protectedPin));
        assert.deepEqual(ticket,{matched:true,paths:[]});
        assert.equal((await remove(a,[photo(protectedPin)])).rowCount,0);
        await makePin(retiringPin);
        await assert.rejects(overlap(monitor,a,admin,()=>withdraw(a,id(74),retiringPin),()=>attach(retiringPin,id(75))),/retired_clover_media/);
        assert.equal((await remove(b,[photo(retiringPin)])).rowCount,1);
        assert.equal((await confirm(b,id(74))).complete,true);
      } finally { await monitor.end(); }
    });
    for (const db of [admin,a,b,c]) await db.end();
  }
});
