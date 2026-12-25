import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { asciiBytes, asciiJson, backupMagic, entryHeader } from '../../src/backupFormat.ts';
import { modules } from '../helpers/journalFs.mts';

const worker = fileURLToPath(new URL('./journalDisk.worker.mts', import.meta.url));
const archive = modules({ 'expo-file-system/legacy': {} })('src/backupArchive');
const legacyName = 'hellolucky.json';

function photo(name: string) {
  return Buffer.concat([Buffer.of(255, 216), Buffer.from(name), Buffer.of(255, 217)]);
}

function fingerprint(name: string) {
  const bytes = photo(name);
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function journal(prefix: string, amount: number) {
  return {
    version: 1,
    settings: { saveLocation: prefix === 'new', sentLuck: prefix === 'new' ? 7 : 0, nickname: 12 },
    finds: Array.from({ length: amount }, (_, i) => ({
      id: prefix + i,
      createdAt: '2026-01-01T00:00:00Z',
      photoUri: prefix + i + '.jpg',
      cloverUri: prefix + i + '-clover.jpg',
      note: 'Synthetic ' + prefix + i,
      aiDetected: true,
    })),
  };
}

type Journal = ReturnType<typeof journal>;
type View = {
  checkpoint?: string;
  recovery: boolean;
  revision: number;
  missing: string[];
  settings: { saveLocation: boolean; sentLuck: number; nickname: number };
  finds: {
    id: string;
    note: string;
    original: ReturnType<typeof fingerprint> | null;
    crop: ReturnType<typeof fingerprint> | null;
  }[];
};

function snapshot(journal: Journal) {
  return journal.finds.map((f) => ({
    id: f.id, note: f.note, original: fingerprint(f.photoUri), crop: fingerprint(f.cloverUri),
  }));
}

async function sandbox(work: (directory: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'hellolucky-journal-disk-'));
  try {
    await work(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

async function exists(directory: string, name: string) {
  try {
    await readFile(join(directory, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return false;
  }
}

async function seed(directory: string, old: Journal, damagedMain = false, missingCrop = false) {
  await mkdir(join(directory, 'finds'));
  await Promise.all(old.finds.flatMap((f) => [f.photoUri, ...(missingCrop ? [] : [f.cloverUri])]
    .map((name) => writeFile(join(directory, 'finds', name), photo(name)))));
  const raw = JSON.stringify(old);
  await writeFile(join(directory, legacyName), damagedMain ? '{' : raw);
  await writeFile(join(directory, legacyName + '.tmp'), damagedMain ? raw : 'partial write');
}

async function incoming(directory: string, next: Journal, version: 1 | 2) {
  const photos = next.finds.flatMap((f) => [f.photoUri, f.cloverUri]);
  const raw = JSON.stringify(next);
  const parts: Uint8Array[] = [];
  if (version === 1) {
    const data = asciiBytes(asciiJson(next));
    parts.push(backupMagic(), entryHeader('data.json', data.length), data);
    for (const name of photos) {
      const bytes = photo(name);
      parts.push(entryHeader('finds/' + name, bytes.length), bytes);
    }
  } else {
    await archive.pack(raw, photos, async (name: string) => photo(name), (bytes: Uint8Array) => parts.push(bytes));
  }
  const file = Buffer.concat(parts);
  await writeFile(join(directory, 'incoming.hlbackup'), file);
  return file;
}

function run(directory: string, action: string, checkpoint?: string, fault = ''): Promise<View> {
  return new Promise((resolve, reject) => {
    const child = fork(worker, [directory, action, checkpoint ?? '', fault], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let view: View | undefined;
    let stderr = '';
    let killed = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(Error('Timed out: ' + action + ' ' + (checkpoint ?? '') + '\n' + stderr));
    }, 60_000);
    child.stderr!.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('message', (message: View) => {
      view = message;
      if (checkpoint && view.checkpoint === checkpoint) killed = child.kill('SIGKILL');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (view && (checkpoint ? killed && signal === 'SIGKILL' : code === 0)) {
        resolve(view);
      } else {
        reject(Error([action, checkpoint, code, signal, stderr].join(' ')));
      }
    });
  });
}

describe('journal on disk', { concurrency: 4 }, () => {
  const migration = [
    'before-move:journal.1:1', 'after-move:journal.1:1',
    'before-move:journal.0:1', 'after-move:journal.0:1',
    'before-move:hellolucky.json.previous:1', 'after-move:hellolucky.json.previous:1',
    'before-move:hellolucky.json.tmp.previous:1', 'after-move:hellolucky.json.tmp.previous:1',
    'before-write:journal.migrated:1', 'after-write:journal.migrated:1',
  ];

  for (const cut of migration) {
    test('migration kill ' + cut, () => sandbox(async (directory) => {
      const old = journal('old', 1);
      const recoverTemporary = cut.includes('.tmp.previous');
      await seed(directory, old, recoverTemporary);
      await run(directory, 'bump', cut);
      const reopened = await run(directory, 'inspect');
      assert.equal(reopened.recovery, false);
      assert.deepEqual(reopened.finds, snapshot(old));
      assert.deepEqual(reopened.settings, old.settings);
      const resumed = await run(directory, 'bump');
      assert.equal(resumed.settings.sentLuck, 1);
      assert.equal(await exists(directory, legacyName), false);
      assert.equal(await exists(directory, legacyName + '.tmp'), false);
      assert.equal(await readFile(join(directory, legacyName + '.previous'), 'utf8'), recoverTemporary ? '{' : JSON.stringify(old));
      assert.equal(await readFile(join(directory, legacyName + '.tmp.previous'), 'utf8'), recoverTemporary ? JSON.stringify(old) : 'partial write');
    }));
  }

  test('two invalid slots and an old-path conflict preserve the input bytes and block writes', () => sandbox(async (directory) => {
    const old = journal('old', 1);
    await seed(directory, old);
    await run(directory, 'bump');
    const conflict = JSON.stringify(journal('other', 1));
    const slot0 = await readFile(join(directory, 'journal.0'));
    const slot1 = await readFile(join(directory, 'journal.1'));
    await writeFile(join(directory, legacyName), conflict);
    assert.equal((await run(directory, 'blocked')).recovery, true);
    assert.equal(await readFile(join(directory, legacyName), 'utf8'), conflict);
    assert.deepEqual(await readFile(join(directory, 'journal.0')), slot0);
    assert.deepEqual(await readFile(join(directory, 'journal.1')), slot1);
    await rm(join(directory, legacyName));
    await writeFile(join(directory, 'journal.0'), 'interrupted zero');
    await writeFile(join(directory, 'journal.1'), 'interrupted one');
    assert.equal((await run(directory, 'blocked')).recovery, true);
    assert.equal(await readFile(join(directory, 'journal.0'), 'utf8'), 'interrupted zero');
    assert.equal(await readFile(join(directory, 'journal.1'), 'utf8'), 'interrupted one');
    assert.deepEqual(await readFile(join(directory, 'finds', 'old0.jpg')), photo('old0.jpg'));
  }));

  test('migration preserves matching IDs and hashes with one missing crop', () => sandbox(async (directory) => {
    const old = journal('old', 1);
    await seed(directory, old, false, true);
    await run(directory, 'bump');
    const reopened = await run(directory, 'inspect');
    assert.equal(reopened.recovery, false);
    assert.deepEqual(reopened.missing, ['old0']);
    assert.deepEqual(reopened.finds, snapshot(old).map((f) => ({ ...f, crop: null })));
  }));

  for (const [index, [cut, switched]] of ([
    ['before-move:generation:1', false], ['after-move:generation:1', false],
    ['after-write:slot-temp:1', false], ['after-delete:journal.0:1', false],
    ['after-move:journal.0:1', true], ['after-move:journal.1:1', true],
    ['after-delete:hellolucky.json.previous:1', true], ['after-delete:finds/old0.jpg:1', true],
  ] as const).entries()) {
    test('replacement kill ' + cut, () => sandbox(async (directory) => {
      const old = journal('old', 1), next = journal('new', 1);
      await seed(directory, old);
      await run(directory, 'bump');
      const file = await incoming(directory, next, index % 2 === 0 ? 1 : 2);
      await run(directory, 'replace', cut);
      const reopened = await run(directory, 'inspect');
      assert.equal(reopened.recovery, false);
      assert.deepEqual(reopened.missing, []);
      assert.deepEqual(reopened.finds, snapshot(switched ? next : old));
      assert.deepEqual(reopened.settings, { saveLocation: false, nickname: 12, sentLuck: switched ? 7 : 1 });
      assert.deepEqual(await readFile(join(directory, 'incoming.hlbackup')), file);
    }));
  }

  for (const [amount, format] of [[0, 1], [305, 2]] as const) {
    test('disk HLB' + format + ' round trip with ' + amount + ' records', () => sandbox(async (directory) => {
      const next = journal('new', amount);
      await seed(directory, journal('old', 1));
      await incoming(directory, next, format);
      const restored = await run(directory, 'replace');
      const reopened = await run(directory, 'inspect');
      assert.equal(reopened.recovery, false);
      assert.deepEqual(restored.finds, snapshot(next));
      assert.deepEqual(reopened.finds, restored.finds);
      assert.deepEqual(reopened.missing, []);
      assert.equal(await exists(directory, 'finds/old0.jpg'), false);
    }));
  }

  for (const [cut, deleted] of ([
    ['after-delete:journal.0:1', false],
    ['after-move:journal.0:1', true],
    ['after-move:journal.1:1', true],
    ['after-delete:finds/old0.jpg:1', true],
  ] as const)) {
    test('deletion kill ' + cut, () => sandbox(async (directory) => {
      const old = journal('old', 2);
      await seed(directory, old);
      await run(directory, 'bump');
      await run(directory, 'delete', cut);
      const reopened = await run(directory, 'inspect');
      assert.equal(reopened.recovery, false);
      assert.deepEqual(reopened.finds, deleted ? snapshot(old).slice(1) : snapshot(old));
      if (!deleted) return;
      // The accepted deletion must survive losing either individual recovery slot.
      const newest = reopened.revision % 2;
      await writeFile(join(directory, 'journal.' + newest), 'unexpected damaged slot');
      const degraded = await run(directory, 'inspect');
      assert.deepEqual(degraded.finds, snapshot(old).slice(1));
      assert.equal(await exists(directory, 'finds/old0.jpg'), false);
      assert.equal(await exists(directory, 'finds/old0-clover.jpg'), false);
    }));
  }


  for (const cut of ['after-move:generation:1', 'after-write:slot-temp:1']) {
    test('orphan restore cleanup ' + cut, () => sandbox(async (directory) => {
      const old = journal('old', 1), next = journal('new', 1);
      await seed(directory, old);
      await run(directory, 'bump');
      const file = await incoming(directory, next, 2);
      await run(directory, 'replace', cut);
      const generationsPath = join(directory, 'journals');
      const [interrupted] = await readdir(generationsPath);
      assert.ok(interrupted);
      const foreign = join(generationsPath, 'foreign');
      await mkdir(foreign);
      await writeFile(join(foreign, 'unclassified.jpg'), 'keep');
      await writeFile(join(directory, 'journal.0.tmp-untagged'), 'keep');
      await writeFile(join(generationsPath, interrupted, 'finds', 'unclassified.jpg'), 'keep');
      const reopened = await run(directory, 'inspect');
      assert.deepEqual(reopened.finds, snapshot(old));
      assert.deepEqual(await readdir(join(generationsPath, interrupted, 'finds')), ['unclassified.jpg']);
      assert.equal(await readFile(join(foreign, 'unclassified.jpg'), 'utf8'), 'keep');
      assert.equal(await readFile(join(directory, 'journal.0.tmp-untagged'), 'utf8'), 'keep');
      assert.equal((await readdir(directory)).some((name) => /^journal\.[01]\.tmp-[a-z0-9]+-[a-z0-9]+$/.test(name)), false);
      assert.deepEqual(await readFile(join(directory, 'incoming.hlbackup')), file);
    }));
  }

  test('orphan snapshot bytes are removed before a later deletion', () => sandbox(async (directory) => {
    await seed(directory, journal('old', 1));
    await run(directory, 'bump');
    await run(directory, 'bump', 'before-move:journal.0:1');
    const temp = (await readdir(directory)).find((name) => name.startsWith('journal.0.tmp-'));
    assert.ok(temp);
    assert.match(await readFile(join(directory, temp), 'utf8'), /Synthetic old0/);
    assert.equal((await run(directory, 'inspect')).recovery, false);
    assert.equal(await exists(directory, temp), false);
    await run(directory, 'delete');
    assert.deepEqual((await run(directory, 'inspect')).finds, []);
  }));

  test('orphan material is kept when the journal needs recovery', () => sandbox(async (directory) => {
    await seed(directory, journal('old', 1));
    await run(directory, 'bump');
    await incoming(directory, journal('new', 1), 2);
    await run(directory, 'replace', 'after-write:slot-temp:1');
    const generationsPath = join(directory, 'journals');
    const [interrupted] = await readdir(generationsPath);
    const temp = (await readdir(directory)).find((name) => name.startsWith('journal.0.tmp-'));
    assert.ok(temp);
    await writeFile(join(directory, 'journal.1'), 'bad latest');
    assert.equal((await run(directory, 'inspect')).recovery, false);
    assert.equal(await exists(directory, temp), true);
    assert.equal(await exists(directory, 'journals/' + interrupted + '/finds/new0.jpg'), true);
    await writeFile(join(directory, 'journal.0'), 'bad other');
    assert.equal((await run(directory, 'blocked')).recovery, true);
    assert.equal(await exists(directory, temp), true);
    assert.equal(await exists(directory, 'journals/' + interrupted + '/finds/new0.jpg'), true);
  }));
});

describe('ENOSPC on disk', { concurrency: 4 }, () => {
  test('ENOSPC during legacy migration preserves the legacy files and allows a retry', () => sandbox(async (directory) => {
    const old = journal('old', 1);
    await seed(directory, old);
    const failed = await run(directory, 'bump-enospc', undefined, 'partial-write:slot-temp:1');
    assert.equal(failed.recovery, false);
    assert.equal(await readFile(join(directory, legacyName), 'utf8'), JSON.stringify(old));
    assert.equal(await readFile(join(directory, legacyName + '.tmp'), 'utf8'), 'partial write');
    const reopened = await run(directory, 'inspect');
    assert.deepEqual(reopened, failed);
    assert.deepEqual(reopened.finds, snapshot(old));
    const retried = await run(directory, 'bump');
    assert.equal(retried.settings.sentLuck, 1);
    assert.deepEqual(retried.finds, snapshot(old));
  }));

  test('ENOSPC during an edit leaves the committed journal byte-for-byte intact', () => sandbox(async (directory) => {
    const old = journal('old', 1);
    await seed(directory, old);
    const committed = await run(directory, 'bump');
    const slots = await Promise.all([0, 1].map((slot) => readFile(join(directory, 'journal.' + slot))));
    const failed = await run(directory, 'bump-enospc', undefined, 'partial-write:slot-temp:1');
    assert.deepEqual(failed, committed);
    assert.deepEqual(await Promise.all([0, 1].map((slot) => readFile(join(directory, 'journal.' + slot)))), slots);
    assert.deepEqual(await run(directory, 'inspect'), committed);
    const accepted = await run(directory, 'bump', undefined, 'enospc-after-move:journal.0:1');
    assert.equal(accepted.settings.sentLuck, 2);
    assert.equal(accepted.revision, committed.revision + 1);
    assert.deepEqual(await run(directory, 'inspect'), accepted);
    assert.deepEqual(accepted.finds, snapshot(old));
  }));

  for (const fault of ['partial-copy:capture-crop:1', 'partial-write:slot-temp:1']) {
    test('ENOSPC during capture releases unused copies ' + fault, () => sandbox(async (directory) => {
      const old = journal('old', 1);
      await seed(directory, old);
      const committed = await run(directory, 'bump');
      const sources = ['capture.jpg', 'capture-crop.jpg'];
      await Promise.all(sources.map((name) => writeFile(join(directory, name), photo(name))));
      const failed = await run(directory, 'capture-enospc', undefined, fault);
      assert.deepEqual(failed, committed);
      assert.deepEqual(await readdir(join(directory, 'finds')), ['old0-clover.jpg', 'old0.jpg']);
      for (const name of sources) assert.deepEqual(await readFile(join(directory, name)), photo(name));
      assert.deepEqual(await run(directory, 'inspect'), committed);
      assert.deepEqual(committed.finds, snapshot(old));
    }));
  }

  for (const [fault, format] of [
    ['partial-write:staged-photo:2', 1],
    ['partial-write:restore-marker:1', 2],
    ['partial-write:slot-temp:1', 2],
    ['partial-write:slot-temp:2', 2],
  ] as const) {
    test('ENOSPC restoring HLB' + format + ' ' + fault, () => sandbox(async (directory) => {
      const old = journal('old', 1), next = journal('new', 1);
      await seed(directory, old);
      const committed = await run(directory, 'bump');
      const file = await incoming(directory, next, format);
      const failed = await run(directory, 'restore-enospc', undefined, fault);
      assert.deepEqual(await readFile(join(directory, 'incoming.hlbackup')), file);
      assert.deepEqual(await readFile(join(directory, 'finds/old0.jpg')), photo('old0.jpg'));
      assert.equal((await readdir(directory)).some((name) => name.startsWith('hl-restore-')), false);
      if (fault === 'partial-write:slot-temp:2') {
        assert.deepEqual(failed, { ...committed, recovery: true });
        const [generation] = await readdir(join(directory, 'journals'));
        assert.ok(generation);
        const stillFull = await run(directory, 'inspect', undefined, 'partial-write:slot-temp:1');
        assert.equal(stillFull.recovery, true);
        assert.deepEqual(await readFile(join(directory, 'finds/old0.jpg')), photo('old0.jpg'));
        assert.deepEqual(await readFile(join(directory, 'journals', generation, 'finds', 'new0.jpg')), photo('new0.jpg'));
      } else {
        assert.deepEqual(failed, committed);
        assert.equal((await readdir(directory)).some((name) => name.startsWith('journal.restore-')), false);
        if (fault === 'partial-write:slot-temp:1') assert.deepEqual(await readdir(join(directory, 'journals')), []);
      }
      const reopened = await run(directory, 'inspect');
      if (fault !== 'partial-write:slot-temp:2') assert.deepEqual(reopened, committed);
      const restored = fault === 'partial-write:slot-temp:2' ? reopened : await run(directory, 'restore');
      assert.deepEqual(restored, {
        recovery: false, revision: committed.revision + 2, missing: [],
        settings: { ...old.settings, sentLuck: 7 }, finds: snapshot(next),
      });
      assert.deepEqual(await readFile(join(directory, 'incoming.hlbackup')), file);
      assert.equal(await exists(directory, 'finds/old0.jpg'), false);
      assert.deepEqual(await run(directory, 'inspect'), restored);
      await writeFile(join(directory, 'journal.' + restored.revision % 2), 'unexpected damaged slot');
      const degraded = await run(directory, 'inspect');
      assert.equal(degraded.recovery, false);
      assert.deepEqual(degraded.finds, snapshot(next));
      assert.deepEqual(degraded.missing, []);
    }));
  }
});
