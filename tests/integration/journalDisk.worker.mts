import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, copyFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { modules } from '../helpers/journalFs.mts';

const [directory, action, checkpoint, fault = ''] = process.argv.slice(2);
const root = resolve(directory);
assert.equal(dirname(root), resolve(tmpdir()));
assert.match(basename(root), /^hellolucky-journal-disk-[a-zA-Z0-9]{6}$/);
const doc = pathToFileURL(root + sep).href;
const stage = doc + 'stage/';
const calls = new Map<string, number>();
let injected = false;

function diskPath(uri: string, allowRoot = false) {
  const path = resolve(fileURLToPath(uri));
  const name = relative(root, path);
  assert.ok((allowRoot || name) && name !== '..' && !name.startsWith('..' + sep) && resolve(root, name) === path);
  return path;
}

function hit(op: string, uri: string, target: string) {
  const name = relative(root, diskPath(uri)).replaceAll(sep, '/').replace(/\/$/, '');
  let key = name;
  if (/^journal\.[01]\.tmp-/.test(name)) key = 'slot-temp';
  if (/^journal\.restore-/.test(name)) key = 'restore-marker';
  if (/^journals\/[^/]+\/finds$/.test(name)) key = 'generation';
  if (/^hl-restore-.*\//.test(name)) key = 'staged-photo';
  if (/^finds\/[^/]+-clover\.jpg$/.test(name)) key = 'capture-crop';
  const event = op + ':' + key;
  const count = (calls.get(event) ?? 0) + 1;
  calls.set(event, count);
  return target === event + ':' + count;
}

function enospc() {
  injected = true;
  return Object.assign(Error('Injected ENOSPC'), { code: 'ENOSPC' });
}

function writeBytes(uri: string, bytes: Uint8Array) {
  if (hit('partial-write', uri, fault)) {
    const prefix = bytes.subarray(0, Math.floor(bytes.length / 2));
    assert.ok(prefix.length > 0 && prefix.length < bytes.length);
    writeFileSync(diskPath(uri), prefix);
    assert.equal(statSync(diskPath(uri)).size, prefix.length);
    throw enospc();
  }
  writeFileSync(diskPath(uri), bytes);
}

async function step(op: string, uri: string) {
  if (hit(op, uri, checkpoint)) {
    process.send!({ checkpoint });
    // Keep the process alive with its IPC channel until the parent force-kills it.
    process.on('message', () => {});
    await new Promise<void>(() => {});
  }
}

async function getInfoAsync(uri: string) {
  try {
    const info = await stat(diskPath(uri));
    return { exists: true, size: info.size, isDirectory: info.isDirectory() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { exists: false };
  }
}

const fs = {
  documentDirectory: doc,
  getInfoAsync,
  readAsStringAsync: (uri: string) => readFile(diskPath(uri), 'utf8'),
  readDirectoryAsync: (uri: string) => readdir(diskPath(uri, true)),
  async writeAsStringAsync(uri: string, content: string) {
    await step('before-write', uri);
    if (fault) writeBytes(uri, Buffer.from(content));
    else await writeFile(diskPath(uri), content);
    await step('after-write', uri);
  },
  async makeDirectoryAsync(uri: string, options?: { intermediates?: boolean }) {
    await mkdir(diskPath(uri), { recursive: options?.intermediates });
  },
  async deleteAsync(uri: string, options?: { idempotent?: boolean }) {
    await step('before-delete', uri);
    await rm(diskPath(uri), { recursive: true, force: options?.idempotent });
    await step('after-delete', uri);
  },
  async moveAsync({ from, to }: { from: string; to: string }) {
    await step('before-move', to);
    assert.equal((await getInfoAsync(to)).exists, false);
    await rename(diskPath(from), diskPath(to));
    if (hit('enospc-after-move', to, fault)) throw enospc();
    await step('after-move', to);
  },
  async copyAsync({ from, to }: { from: string; to: string }) {
    if (hit('partial-copy', to, fault)) {
      const bytes = await readFile(diskPath(from));
      const prefix = bytes.subarray(0, Math.floor(bytes.length / 2));
      assert.ok(prefix.length > 0 && prefix.length < bytes.length);
      await writeFile(diskPath(to), prefix);
      assert.equal((await stat(diskPath(to))).size, prefix.length);
      throw enospc();
    }
    await copyFile(diskPath(from), diskPath(to));
  },
};

// Model the synchronous Expo file calls at the restore entry point on the same temp disk.
class Directory {
  uri: string;
  constructor(parent: Directory | string, name?: string) {
    this.uri = typeof parent === 'string' ? parent : new URL(name + '/', parent.uri).href;
  }
  get exists() { return existsSync(diskPath(this.uri)); }
  create() { mkdirSync(diskPath(this.uri)); }
  delete() { rmSync(diskPath(this.uri), { recursive: true }); }
}

class File {
  uri: string;
  constructor(parent: Directory, name: string) { this.uri = new URL(name, parent.uri).href; }
  static async pickFileAsync() { return new File(new Directory(doc), 'incoming.hlbackup'); }
  get exists() { return existsSync(diskPath(this.uri)); }
  get size() { return statSync(diskPath(this.uri)).size; }
  create() { writeFileSync(diskPath(this.uri), '', { flag: 'wx' }); }
  write(bytes: Uint8Array) { writeBytes(this.uri, bytes); }
  bytes() { return readFile(diskPath(this.uri)); }
  open() {
    const bytes = readFileSync(diskPath(this.uri));
    return {
      offset: 0,
      readBytes(size: number) {
        const start = this.offset;
        this.offset += size;
        return bytes.subarray(start, this.offset);
      },
      close() {},
    };
  }
}

const load = modules({
  react: { useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot() },
  'expo-file-system/legacy': fs,
  'expo-file-system': { Directory, File, Paths: { document: new Directory(doc), availableDiskSpace: 2 ** 30 } },
  'react-native': { Image: { getSize: async () => ({ width: 1, height: 1 }) } },
  'react-native-share': {},
});
const store = load('src/services/findsStore');
const archive = load('src/backupArchive');

async function stageBackup() {
  const source = await readFile(diskPath(doc + 'incoming.hlbackup'));
  await fs.makeDirectoryAsync(stage);
  let offset = 0;
  return archive.unpack(
    source.length,
    (size: number) => {
      const start = offset;
      offset += size;
      return source.subarray(start, offset);
    },
    async (name: string, bytes: Uint8Array) => writeFile(diskPath(stage + name), bytes),
  );
}

async function fingerprint(uri?: string) {
  if (!uri || !(await getInfoAsync(uri)).exists) return null;
  const bytes = await readFile(diskPath(uri));
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function summarize() {
  const { finds, settings } = store.journalSnapshot();
  return {
    recovery: store.useRecovery(),
    revision: store.journalRevision(),
    missing: store.useMissingPhotos(),
    settings: { sentLuck: settings.sentLuck, saveLocation: settings.saveLocation, nickname: settings.nickname },
    finds: await Promise.all(finds.map(async (f: { id: string; note: string; photoUri: string; cloverUri: string }) => ({
      id: f.id, note: f.note, original: await fingerprint(f.photoUri), crop: await fingerprint(f.cloverUri),
    }))),
  };
}

await store.loadStore();
switch (action) {
  case 'bump':
    await store.bumpCounters({ sentLuck: 1 });
    break;
  case 'bump-enospc':
    await assert.rejects(store.bumpCounters({ sentLuck: 1 }), { code: 'ENOSPC' });
    break;
  case 'capture-enospc':
    await assert.rejects(store.addFind({
      tempPhotoUri: doc + 'capture.jpg', tempCloverUri: doc + 'capture-crop.jpg', aiDetected: true,
    }), { code: 'ENOSPC' });
    break;
  case 'blocked':
    await assert.rejects(store.bumpCounters({ sentLuck: 1 }), /Read-only recovery/);
    break;
  case 'replace': {
    const info = await stageBackup();
    await store.replaceJournal(info.raw, stage);
    break;
  }
  case 'restore':
  case 'restore-enospc': {
    const { restoreBackup } = load('src/services/backup');
    let confirmed = false;
    const restore = restoreBackup(async () => { confirmed = true; return true; });
    if (action === 'restore') assert.equal(await restore, 'restored');
    else if (fault === 'partial-write:slot-temp:2') await assert.rejects(restore, /Journal needs recovery/);
    else await assert.rejects(restore, { code: 'ENOSPC' });
    assert.equal(confirmed, !fault.startsWith('partial-write:staged-photo:'));
    break;
  }
  case 'delete':
    await store.deleteFind('old0');
    break;
  case 'inspect':
    break;
  default:
    assert.fail('Unknown action ' + action);
}

if (fault) assert.ok(injected, 'The expected fault must be reached');

process.send!(await summarize(), () => process.disconnect());
