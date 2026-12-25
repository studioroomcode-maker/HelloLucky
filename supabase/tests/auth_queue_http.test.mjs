// Supabase SDK + app queue + SQL. Only the HTTP endpoints and native storage are fixtures.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { device, modules } from '../../tests/helpers/journalFs.mts';
import { bootstrap, migration, sql, id, owner, other, photo } from './qa_fixture.mjs';

const { PGlite } = await import(process.env.HELLOLUCKY_PGLITE_ENTRY
  ? pathToFileURL(process.env.HELLOLUCKY_PGLITE_ENTRY).href : '@electric-sql/pglite');

test('05/08 · offline deletion, expired session and account change during withdrawal', { timeout: 120000 }, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db);
  await db.exec(sql(migration));
  await db.exec(sql('migrations/20261221_map_post_receipts.sql'));
  const pin = id(801), protectedPin = id(802);
  for (const [uid, key] of [[owner, pin], [other, protectedPin]]) {
    await db.query(`insert into shared_finds (id,user_id,latitude,longitude,found_at,has_photo)
      values ($1,$2,0,0,now(),true)`, [key,uid]);
    await db.query("insert into storage.objects(bucket_id,name) values ('clovers',$1)", [photo(key,uid)]);
  }
  const errors = [], calls = [], deletes = [], refreshes = [], operations = [];
  const tokens = new Map(), renewals = new Map();
  let offline = false, login = owner, onReceipt, revoked = false;
  const grant = uid => {
    const access = 'local-access-' + tokens.size, refresh = 'local-refresh-' + tokens.size;
    tokens.set('Bearer ' + access, uid);
    renewals.set(refresh, uid);
    return { access_token: access, refresh_token: refresh, token_type:'bearer', expires_in:3600,
      user: {id:uid, aud:'authenticated', is_anonymous:true} };
  };
  const server = createServer(async (req, res) => {
    const reply = (status,data) => {
      res.writeHead(status, {'Content-Type':'application/json'});
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let bytes = '';
      for await (const chunk of req) bytes += chunk;
      const body = bytes ? JSON.parse(bytes) : {};
      const route = req.method + ' ' + url.pathname;
      if (route === 'POST /auth/v1/signup') return reply(200, grant(login));
      if (route === 'POST /auth/v1/token') {
        assert.equal(url.searchParams.get('grant_type'), 'refresh_token');
        const uid = renewals.get(body.refresh_token);
        assert.ok(uid);
        refreshes.push(uid);
        renewals.delete(body.refresh_token);
        if (revoked) return reply(400, {code:'refresh_token_not_found', message:'Refresh token revoked'});
        return reply(200, grant(uid));
      }
      const uid = tokens.get(req.headers.authorization);
      assert.ok(uid);
      calls.push(uid);
      if (offline) return reply(503, {message:'test endpoint offline'});
      const query = (statement, params) => db.transaction(async tx => {
        await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [uid]);
        await tx.exec('set local role authenticated');
        return (await tx.query(statement,params)).rows;
      });
      if (route === 'POST /rest/v1/rpc/withdraw_map_pins') {
        operations.push(body.p_operation_id);
        const [row] = await query('select withdraw_map_pins($1,$2,$3) result',
          [body.p_owner_id, body.p_operation_id, body.p_pin_id]);
        if (onReceipt) await onReceipt();
        return reply(200,row.result);
      }
      if (route === 'POST /rest/v1/rpc/confirm_map_pin_withdrawal') {
        const [row] = await query('select confirm_map_pin_withdrawal($1,$2) result',
          [body.p_owner_id,body.p_operation_id]);
        return reply(200,row.result);
      }
      if (route === 'DELETE /storage/v1/object/clovers') {
        const rows = await query("delete from storage.objects where bucket_id='clovers' and name=any($1) returning name",
          [body.prefixes]);
        deletes.push(...rows.map(row => row.name));
        return reply(200,rows);
      }
      throw new Error('Unexpected fixture route ' + route);
    } catch (error) {
      errors.push(error.message);
      return reply(400, {message:'fixture failure'});
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const files = device();
  const saved = new Map();
  const storage = {
    getItem: async k => saved.get(k) ?? null,
    setItem: async (k,v) => { saved.set(k,v); },
    removeItem: async k => { saved.delete(k); },
  };
  const start = async () => {
    let client;
    const load = modules({
      ...files.native,
      'react-native-url-polyfill/auto':{},
      '@react-native-async-storage/async-storage':storage,
      '@supabase/supabase-js':{createClient(endpoint,key,options) {
        assert.equal(endpoint,url);
        client = createClient(endpoint,key, {auth:{...options.auth, autoRefreshToken:false}});
        return client;
      }},
      'expo-localization':{getCalendars:()=>[]},
      '../config/backend':{BACKEND:{url,anonKey:'local-only'}},
      './location':{cityCenter:()=>undefined},
    });
    const app = load('src/services/sharing');
    const journal = load('src/services/findsStore');
    await journal.loadStore();
    const signIn = async uid => {
      login = uid;
      const {data,error} = await client.auth.signInAnonymously();
      assert.ifError(error);
      assert.equal(data.user.id,uid);
    };
    return { app, journal, signIn, queue:load('src/services/shareQueue') };
  };
  function expire() {
    const sessions = [...saved].filter(([,v]) => JSON.parse(v)?.access_token);
    assert.equal(sessions.length,1);
    const [key, raw] = sessions[0];
    const session = JSON.parse(raw);
    tokens.delete('Bearer ' + session.access_token);
    saved.set(key, JSON.stringify({...session, expires_at:Math.floor(Date.now()/1000)-60}));
  }

  const first = await start();
  await first.signIn(owner);
  await first.journal.updateFind('a',{sharedId:pin,sharedOwner:owner});
  offline = true;
  assert.equal(await first.app.unshareFind(first.journal.getFind('a'),true), false);
  await first.journal.deleteFind('a');
  const [job] = await first.queue.jobs();
  assert.equal(job.owner,owner);
  assert.equal(await first.app.pendingShares(),1);
  assert.deepEqual(operations,[]);
  t.diagnostic('Offline deletion persisted one withdrawal before the last local record was removed');

  offline = false;
  expire();
  const second = await start();
  assert.deepEqual(second.journal.journalSnapshot().finds,[]);
  assert.equal(await second.app.currentUserId(),owner);
  assert.deepEqual(refreshes,[owner]);
  assert.equal(await second.app.pendingShares(),1);
  onReceipt = async () => {
    onReceipt = undefined;
    await second.signIn(other);
  };
  const displayed = await second.app.pendingShareStatus();
  assert.deepEqual(displayed, {owner, count:1});
  const retry = () => second.app.retryPendingShares(displayed.owner);
  await assert.rejects(retry(), /Account changed/);
  await assert.rejects(retry(), /Account changed/);
  assert.equal(await second.app.currentUserId(),other);
  assert.equal(await second.app.pendingShares(),0);
  assert.equal((await second.queue.jobs())[0].op,job.op);
  assert.deepEqual(deletes,[]);
  await second.app.retryShareQueue();
  assert.deepEqual(operations,[job.op]);
  t.diagnostic('Receipt-time switch and stale retry both rejected. No false success for a different account');

  await second.signIn(owner);
  expire();
  revoked = true;
  const revokedSession = await start();
  await revokedSession.app.currentUserId().catch(() => undefined);
  assert.equal(await revokedSession.app.currentUserId(),undefined);
  await assert.rejects(revokedSession.app.retryPendingShares(owner), /Account changed/);
  await revokedSession.app.retryShareQueue();
  assert.equal((await revokedSession.queue.jobs())[0].op,job.op);
  assert.deepEqual(operations,[job.op]);
  assert.deepEqual(refreshes,[owner,owner]);
  revoked = false;
  await revokedSession.signIn(owner);
  assert.deepEqual(await revokedSession.app.retryPendingShares(owner), {owner, count:0});
  await revokedSession.app.retryShareQueue();
  assert.deepEqual(await revokedSession.queue.jobs(),[]);
  assert.deepEqual(operations,[job.op,job.op]);
  assert.deepEqual(deletes,[photo(pin)]);
  assert.equal(calls.every(uid => uid === owner),true);
  assert.deepEqual((await db.query('select name from storage.objects')).rows,[{name:photo(protectedPin,other)}]);
  assert.deepEqual((await db.query('select id from shared_finds')).rows,[{id:protectedPin}]);
  assert.deepEqual((await db.query('select operation_id from map_withdrawal_receipts')).rows,[{operation_id:job.op}]);
  assert.deepEqual(errors,[]);
  t.diagnostic('One SQL receipt and one deletion after revoked refresh and recovery. Other account untouched');
});
