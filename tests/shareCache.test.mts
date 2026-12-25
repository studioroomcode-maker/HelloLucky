import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { device, modules } from './helpers/journalFs.mts';

test('a map photo requests revalidation and a denied withdrawal waits for manual retry', async t => {
  const user = '00000000-0000-4000-8000-000000000001';
  let object: Buffer | undefined;
  let path = '', policy = '', pin = '', removals = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const bytes = Buffer.concat(chunks);
    if (req.method === 'POST' && req.url === '/storage/v1/object/clovers/' + path) {
      policy = req.headers['cache-control'] ?? '';
      object = bytes;
      res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({Key:path}));
    } else if (req.method === 'GET' && req.url === '/storage/v1/object/public/clovers/' + path && object) {
      res.writeHead(200, {'cache-control':policy}).end(object);
    } else if (req.method === 'DELETE' && req.url === '/storage/v1/object/clovers'
      && JSON.stringify(JSON.parse(bytes.toString()).prefixes) === JSON.stringify([path])) {
      if (++removals === 1) {
        res.writeHead(403, {'content-type':'application/json'}).end(JSON.stringify({
          statusCode:'403', error:'Forbidden', message:'fixture denies removal',
        }));
        return;
      }
      object = undefined;
      res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify([{name:path}]));
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const endpoint = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  const sdk = createClient(endpoint, 'fixture', { auth: {autoRefreshToken:false, persistSession:false} });
  const d = device();
  const crop = 'file:///doc/finds/a-clover.jpg';
  const journal = JSON.parse(d.disk.get(d.main)!);
  Object.assign(journal.finds[0], {cloverUri:crop, latitude:0, longitude:0});
  d.disk.set(d.main,JSON.stringify(journal));
  d.disk.set(crop,Buffer.from('fixture crop').toString('base64'));
  const load = modules({
    ...d.native,
    'expo-file-system/legacy': {...d.fs, EncodingType:{Base64:'base64'}},
    'react-native-url-polyfill/auto':{},
    '@react-native-async-storage/async-storage':{},
    '@supabase/supabase-js':{createClient:()=>({
      auth:{getSession:async()=>({data:{session:{user:{id:user}}}})},
      storage:sdk.storage,
      async rpc(name:string, args:{p_id:string}) {
        switch(name) {
          case 'prepare_map_pin': pin=args.p_id; path=user+'/'+pin+'.jpg'; return {data:pin};
          case 'publish_map_pin': return {data:pin};
          case 'withdraw_map_pins': return {data:{matched:true,paths:[path]}};
          case 'confirm_map_pin_withdrawal': return {data:{complete:!object,pendingPaths:object?[path]:[]}};
          default: throw Error('Unexpected RPC '+name);
        }
      },
    })},
    'expo-localization':{getCalendars:()=>[]},
    '../config/backend':{BACKEND:{url:endpoint,anonKey:'fixture'}},
    './location':{cityCenter:()=>undefined},
  });
  const app = load('src/services/sharing');
  const store = load('src/services/findsStore');
  await store.loadStore();
  await store.updateSettings({mapRules:store.MAP_RULES,saveLocation:true});
  await app.shareFind(store.getFind('a'));
  const url = app.cloverPhotoUrl({user_id:user,id:pin,has_photo:true});
  assert.equal(url, endpoint+'/storage/v1/object/public/clovers/'+path);
  const first = await fetch(url);
  assert.equal(await first.text(),'fixture crop');
  const header = first.headers.get('cache-control');
  assert.match(header ?? '', /^max-age=\d+$/);
  assert.equal(await app.unshareFind(store.getFind('a')),false);
  assert.equal(removals,1);
  assert.equal(store.getFind('a').sharedId,pin);
  const queue = load('src/services/shareQueue');
  // Make the job eligible for a network retry without waiting for a timer.
  await queue.jobs((rows: {next?:number}[]) => rows.map(row => ({...row,next:0})));
  await app.retryShareQueue(false);
  assert.equal(removals,1,'a denied object deletion should not repeat in the background');
  assert.equal(await app.pendingShares(),1);
  t.diagnostic('HTTP 403 retained the withdrawal without a second background request');
  assert.deepEqual(await app.retryPendingShares(user),{owner:user,count:0});
  assert.equal(removals,2);
  assert.equal(store.getFind('a').sharedId,undefined);
  assert.equal((await fetch(url)).status,404);
  t.diagnostic('Upload policy ' + header + ', origin returned 404 after withdrawal');
  // The fixture echoes upload metadata. Actual edge caches are tested separately.
  assert.equal(header,'max-age=0');
});
