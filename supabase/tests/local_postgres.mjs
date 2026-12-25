// Tests always create their own loopback-only cluster. No DSN or external server is accepted.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';

async function reservePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((done) => socket.close(done));
  return port;
}

export async function startCluster(t) {
  const dir = process.env.HL_QA_PG_MODULES;
  if (!dir) throw Error('Set HL_QA_PG_MODULES to the isolated test node_modules directory');
  const require = createRequire(import.meta.url);
  const { Client } = require(resolve(dir, 'pg'));
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const bin = resolve(dir, '@embedded-postgres', platform + '-' + process.arch, 'native', 'bin');
  const port = await reservePort();
  const password = randomBytes(24).toString('hex');
  const root = mkdtempSync(join(tmpdir(), 'hl-local-pg-'));
  const data = join(root, 'data');
  const auth = join(root, 'pw');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG|DATABASE_URL|SUPABASE/i.test(k)));
  const run = (name, args) => execFileSync(join(bin, name + (process.platform === 'win32' ? '.exe' : '')),
    args, { cwd: root, env, windowsHide: true, stdio: name === 'pg_ctl' ? 'ignore' : ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  const clients = new Set();
  t.after(async () => {
    await Promise.allSettled([...clients].map(c => c.end()));
    if (existsSync(join(data, 'postmaster.pid'))) run('pg_ctl', ['-D',data,'stop','-m','fast','-w']);
    // pg_ctl can return before Windows releases the server log and WAL handles.
    if (existsSync(join(data, 'postmaster.pid'))) throw Error('Test cluster has not stopped');
    await rm(root, {recursive:true, force:true, maxRetries:15, retryDelay:150});
  });
  writeFileSync(auth, password, {mode:0o600});
  try {
    run('initdb', ['-D', data, '-U','hl_local', '--auth=scram-sha-256','--pwfile='+auth,
      '--no-locale','--encoding=UTF8','--no-sync']);
  } finally { unlinkSync(auth); }
  run('pg_ctl', ['-D',data,'-l',join(root,'postgres.log'),'-o',
    '-p '+port+' -h 127.0.0.1 -c shared_buffers=24MB -c max_connections=25 -c statement_timeout=15000 -c lock_timeout=10000','start','-w']);
  const connect = async (database='postgres') => {
    const c = new Client({host:'127.0.0.1', port, database, user:'hl_local', password, ssl:false, connectionTimeoutMillis:10000});
    await c.connect();
    clients.add(c);
    c.once('end', () => clients.delete(c));
    return c;
  };
  return { connect };
}
