// Narrow HTTP fixture. The client, Postgres, object bytes and RLS are real.
// Auth and the two PostgREST routes + one Storage route are test doubles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, writeFile, unlink, rm } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
import { device, modules } from '../../tests/helpers/journalFs.mts';
import { bootstrap, migration, sql, id, owner, other, recipient, photo } from './qa_fixture.mjs';
import { startCluster } from './local_postgres.mjs';

test('05 · real app and SDK resume 101 local files after partial response, account switch and new post',
  {timeout:360000},async t=>{
    const {connect}=await startCluster(t);
    const admin=await connect(), account=await connect();
    await bootstrap({ exec: query=>admin.query(query) });
    await admin.query(sql(migration));
    await admin.query(sql('migrations/20261221_map_post_receipts.sql'));
    await account.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
    await account.query('set role authenticated');

    const temp=await mkdtemp(join(tmpdir(),'hl-objects-'));
    const names=new Map();
    const pinIds=Array.from({length:101},(_,i)=>id(100+i));
    const mixed=id(400), later=id(401), orphan=id(402), otherPin=id(403);
    const protectedPaths=[photo(mixed),photo(orphan),photo(otherPin,other)];
    const stage=async (p,user=owner,makePin=true)=>{
      const path=photo(p,user);
      // The HTTP request cannot specify a disk path.
      names.set(path,join(temp,p+'.jpg'));
      await writeFile(names.get(path),'fixture:'+p);
      await admin.query("insert into storage.objects (bucket_id,name) values ('clovers',$1)",[path]);
      if (makePin) await admin.query(`insert into shared_finds(id,user_id,latitude,longitude,found_at,created_at,has_photo)
        values ($1,$2,0,0,now(),now()-interval '7 days',true)`,[p,user]);
    };
    let active=owner, fail=true;
    const batches=[], unexpected=[];
    const server=createServer(async(req,res)=>{
      const reply=(status,data)=>{
        res.writeHead(status,{'Content-Type':'application/json'});
        res.end(JSON.stringify(data));
      };
      try {
        const url=new URL(req.url,'http://127.0.0.1');
        let input='';
        for await (const data of req) input+=data;
        const body=JSON.parse(input);
        assert.equal(active,owner);
        if(req.method==='POST' && url.pathname==='/rest/v1/rpc/withdraw_map_pins'){
          const {rows}=await account.query('select withdraw_map_pins($1,$2,$3) result',
            [body.p_owner_id,body.p_operation_id,body.p_pin_id]);
          return reply(200,rows[0].result);
        }
        if(req.method==='POST' && url.pathname==='/rest/v1/rpc/confirm_map_pin_withdrawal'){
          const {rows}=await account.query('select confirm_map_pin_withdrawal($1,$2) result',
            [body.p_owner_id,body.p_operation_id]);
          return reply(200,rows[0].result);
        }
        if(req.method==='DELETE' && url.pathname==='/storage/v1/object/clovers'){
          const paths=body.prefixes;
          assert.ok(paths.every(p=>names.has(p) && !protectedPaths.includes(p)));
          batches.push(paths.length);
          const {rows}=await account.query("delete from storage.objects where bucket_id='clovers' and name=any($1) returning name",
            [fail?paths.slice(0,31):paths]);
          for(const {name} of rows) await unlink(names.get(name));
          if(fail){
            fail=false;
            return reply(503,{statusCode:'503',message:'simulated interrupted removal'});
          }
          return reply(200,rows);
        }
        throw Error('unexpected route '+req.method+' '+url.pathname);
      } catch(error) {
        unexpected.push(error.message);
        reply(400,{message:error.message});
      }
    });
    t.after(async()=>{
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
      await rm(temp,{recursive:true,force:true,maxRetries:5});
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    for(const p of [...pinIds,mixed]) await stage(p);
    await stage(orphan,owner,false);
    await stage(otherPin,other);
    await admin.query(`insert into lucky_letters(id,sender,recipient,message_key,card_key,delivered_at,photo)
      values ($1,$2,$3,1,1,now(),$4)`,[id(420),owner,recipient,photo(mixed)]);
    const endpoint='http://127.0.0.1:'+server.address().port;
    const sdk=createClient(endpoint,'local-test-only',{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}});
    const app=()=>modules({
      ...device().native,
      'react-native-url-polyfill/auto':{},
      '@react-native-async-storage/async-storage':{},
      '@supabase/supabase-js':{createClient:()=>({
        auth:{getSession:async()=>({data:{session:{user:{id:active}}},error:null})},
        rpc:sdk.rpc.bind(sdk),storage:sdk.storage
      })},
      'expo-localization':{getCalendars:()=>[]},
      '../config/backend':{BACKEND:{url:endpoint,anonKey:'local-test-only'}},
      './location':{cityCenter:()=>undefined}
    })('src/services/sharing');
    const operation=id(450);
    await assert.rejects(app().withdrawMapPins(owner,operation),e=>e.message==='simulated interrupted removal');
    assert.deepEqual(batches,[100]);
    await stage(later);
    active=other;
    await assert.rejects(app().withdrawMapPins(owner,operation),/session mismatch/);
    active=owner;
    await app().withdrawMapPins(owner,operation);
    await app().withdrawMapPins(owner,operation);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(batches,[100,70]);
    const expected=[...protectedPaths,photo(later)].sort();
    const catalog=await admin.query("select name from storage.objects where bucket_id='clovers' order by name");
    assert.deepEqual(catalog.rows.map(r=>r.name),expected);
    for(const [name,path] of names){
      if(expected.includes(name)) assert.equal(await readFile(path,'utf8'),'fixture:'+name.slice(-40,-4));
      else await assert.rejects(readFile(path),{code:'ENOENT'});
    }
    t.diagnostic('101 deleted, 31 before 503, 70 after retry, 4 protected files byte verified');
  });
