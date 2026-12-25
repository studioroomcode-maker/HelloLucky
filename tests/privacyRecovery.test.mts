import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device, fixture, modules } from './helpers/journalFs.mts';
import { createFakeSharing } from './helpers/fakeSharing.mts';

test('a short copy that returned success cannot replace a full photo or crop', async () => {
  for (const truncated of ['original', 'crop']) {
    const d = device();
    const store = d.store();
    await store.loadStore();
    const before = store.journalRevision();
    const tempPhotoUri = 'file:///cache/new.jpg', tempCloverUri = 'file:///cache/crop.jpg';
    d.disk.set(tempPhotoUri, 'original');
    d.disk.set(tempCloverUri, 'crop');
    const copy = d.fs.copyAsync;
    d.fs.copyAsync = async ({from, to}) => {
      await copy({from, to});
      if (d.disk.get(from) === truncated) d.disk.set(to, truncated.slice(0, 2));
    };
    await assert.rejects(store.addFind({tempPhotoUri, tempCloverUri, aiDetected: true}), /Incomplete photo copy/);
    assert.equal(store.journalRevision(), before);
    assert.equal(d.disk.get(tempPhotoUri), 'original');
    assert.equal(d.disk.get(tempCloverUri), 'crop');
    assert.equal([...d.disk.keys()].filter(path => path.includes('/finds/')).length, 1);
    const reopened = d.store();
    await reopened.loadStore();
    assert.deepEqual(reopened.journalSnapshot().finds.map((f: {id:string}) => f.id), ['a']);
  }
});

test('partial photo copy and uncommitted restore clean only their new files', async () => {
  const d = device();
  const store = d.store();
  await store.loadStore();
  d.disk.set('file:///cache/new.jpg', 'original');
  await assert.rejects(store.addFind({
    tempPhotoUri: 'file:///cache/new.jpg', tempCloverUri: 'file:///cache/absent.jpg', aiDetected: true,
  }));
  assert.equal(d.disk.get('file:///cache/new.jpg'), 'original');
  assert.equal([...d.disk.keys()].filter(path => path.includes('/finds/')).length, 1);
  d.disk.set('file:///cache/restore/extra.jpg', 'unused');
  await assert.rejects(store.replaceJournal(JSON.stringify(fixture('missing')), 'file:///cache/restore/'));
  assert.equal([...d.disk.keys()].filter(path => path.includes('/journals/')).length, 0);
  assert.equal(d.disk.get(store.getFind('a').photoUri), 'old');
});

test('capture preserves its copies while the committed slot cannot be verified', async () => {
  const d = device();
  const store = d.store();
  await store.bumpCounters({ sentLuck: 1 });
  d.disk.set('file:///cache/new.jpg', 'original');
  d.disk.set('file:///cache/crop.jpg', 'crop');
  const slot = 'file:///doc/journal.0';
  let renamed = false;
  d.interrupt((op, path) => {
    if (path !== slot) return;
    if (op === 'moved') {
      renamed = true;
      throw Object.assign(Error('Full disk after rename'), { code: 'ENOSPC' });
    }
    if (renamed && op === 'stat') throw Error('Cannot verify slot');
  });
  await assert.rejects(store.addFind({
    tempPhotoUri: 'file:///cache/new.jpg', tempCloverUri: 'file:///cache/crop.jpg', aiDetected: true,
  }), /Cannot verify slot/);
  assert.equal(store.useRecovery(), true);

  d.interrupt();
  const reopened = d.store();
  await reopened.loadStore();
  assert.equal(reopened.useRecovery(), false);
  assert.deepEqual(reopened.useMissingPhotos(), []);
  const [captured, previous] = reopened.journalSnapshot().finds;
  assert.equal(d.disk.get(captured.photoUri), 'original');
  assert.equal(d.disk.get(captured.cloverUri), 'crop');
  assert.equal(d.disk.get(previous.photoUri), 'old');
});

test('a restore never enables local GPS or clears current moderation preferences', async () => {
  const d = device(),
    store = d.store();
  await store.loadStore();
  await store.updateSettings({ saveLocation: false, hiddenPins: ['hidden'], blockedUsers: ['blocked'] });
  const before = store.journalGeneration();
  d.disk.set('file:///cache/stage/b.jpg', 'b');
  await store.replaceJournal(
    JSON.stringify({ ...fixture('b'), settings: { mapRules: 4, autoPublish: true, saveLocation: true } }),
    'file:///cache/stage/',
  );
  const restored = d.store();
  await restored.loadStore();
  const s = restored.getSettings();
  assert.deepEqual([s.saveLocation, s.autoPublish, s.mapRules], [false, false, 0]);
  assert.deepEqual([s.hiddenPins, s.blockedUsers], [['hidden'], ['blocked']]);
  await assert.rejects(store.addFind({ tempPhotoUri: 'file:///missing', aiDetected: true }, before), /Stale/);
});

test('bulk receipt alone cannot unlink a legacy pin from a different owner', async () => {
  const find = { ...fixture().finds[0], sharedId: 'old' };
  const fake = createFakeSharing({
    owner: 'B',
    pins: [{ user_id: 'A', id: 'old', has_photo: false }],
    objects: [],
    finds: [find],
  });
  const { journal, sharing } = fake.restart();
  await journal.loadStore();
  assert.equal(await sharing.unshareAll([find]), false);
  assert.equal(journal.getFind('a')?.sharedId, 'old');
  assert.equal(fake.pins.get('old')?.user_id, 'A');
  assert.equal(await sharing.pendingShares(), 1);
});

test('Android selection retains an exported file until expiry and cancellation removes it', async () => {
  for (const success of [true, false]) {
    const local = device();
    const files = new Map();
    class File {
      name: string;
      uri: string;
      constructor(_dir: unknown, name: string) {
        this.name = name;
        this.uri = 'cache/' + name;
      }
      create() {
        files.set(this.name, this);
      }
      open() {
        return { close() {}, writeBytes() {} };
      }
      get exists() {
        return files.has(this.name);
      }
      delete() {
        files.delete(this.name);
      }
    }
    const cache = { list: () => [...files.values()] };
    const api = modules({
      ...local.native,
      'expo-file-system': { File, Paths: { availableDiskSpace: 1e9, cache, document: { list: () => [] } } },
      'react-native': { Platform: { OS: 'android' } },
      'react-native-share': { open: async () => ({ success, dismissedAction: !success }) },
      './findsStore': {
        leaseJournal: async () => ({
          journal: { version: 1, finds: [], settings: {} },
          paths: [],
          release: async () => {},
        }),
      },
    })('src/services/backup');
    await api.exportBackup();
    assert.equal(files.size, success ? 1 : 0);
    api.expireBackups(Date.now() + 86400001);
    assert.equal(files.size, 0);
  }
});
test('Android content picker copies into owned storage and handles native cancellation', async () => {
  let copied = false,
    deleted = false,
    cancel = false;
  const local = device();
  const remote = {
    uri: 'content://test/file',
    size: 200,
    open() {
      throw Error('Cannot open SAF');
    },
  };
  class File {
    uri = 'file:///cache/owned.hlbackup';
    size = 200;
    exists = true;
    static async pickFileAsync() {
      if (cancel) throw { code: 'ERR_PICKER_CANCELLED' };
      return remote;
    }
    open() {
      assert.ok(copied);
      return {
        close() {},
        readBytes() {
          return new Uint8Array();
        },
      };
    }
    delete() {
      deleted = true;
    }
  }
  class Directory {
    uri = 'file:///doc/stage';
    create() {}
  }
  const api = modules({
    ...local.native,
    'expo-file-system': { File, Directory, Paths: { availableDiskSpace: 1e9 } },
    'expo-file-system/legacy': {
      ...local.fs,
      copyAsync: async ({ from, to }: any) => {
        assert.equal(from, remote.uri);
        assert.equal(to, 'file:///cache/owned.hlbackup');
        copied = true;
      },
    },
    'react-native': { Platform: { OS: 'android' } },
    'react-native-share': {},
    '../backupArchive': {
      space() {},
      async unpack() {
        return { count: 0, photos: 0 };
      },
    },
    './findsStore': { journalRevision: () => 1 },
  })('src/services/backup');
  assert.equal(await api.restoreBackup(async () => false), 'cancelled');
  assert.ok(copied && deleted);
  cancel = true;
  assert.equal(await api.restoreBackup(async () => true), 'cancelled');
});
