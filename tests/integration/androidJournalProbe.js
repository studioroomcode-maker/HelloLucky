// Standalone Expo entry for a disposable QA build only. Never import from the application.
import { registerRootComponent } from 'expo';
import { useEffect, useState } from 'react';
import { View, Text, Button, Image, Platform } from 'react-native';
import * as fs from 'expo-file-system/legacy';
import { Directory, File, Paths } from 'expo-file-system';
import { pack } from '../../src/backupArchive';
import { checksum } from '../../src/services/durable';
import { expireBackups, exportBackup, restoreBackup } from '../../src/services/backup';
import * as journal from '../../src/services/findsStore';

const root = fs.documentDirectory;
const fixture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function check(ok, step) {
  if (!ok) throw Error('Check failed ' + step);
}
const note = '검증 🍀';
async function verifyCurrent() {
  const items = journal.journalSnapshot().finds;
  check(items.length === 1 && items[0].note === note, 'journal');
  check(!journal.getSettings().saveLocation && !journal.getSettings().autoPublish, 'privacy');
  const expected = checksum(await new File(Paths.cache, 'fixture.png').bytes());
  for (const path of [items[0].photoUri, items[0].cloverUri]) {
    const image = new File(path);
    check(image.exists && checksum(await image.bytes()) === expected, 'bytes');
    const decoded = await Image.getSize(path);
    check(decoded.width === 1 && decoded.height === 1, 'decode');
  }
}

async function prepare() {
  check(Platform.OS === 'android' && root?.includes('/com.hellolucky.localqa/'), 'isolated Android QA only');
  await journal.loadStore();
  const phase = new File(Paths.document, 'qa-phase');
  if (phase.exists) {
    const value = await phase.text();
    if (value === 'deleted') {
      check(journal.journalSnapshot().finds.length === 0 && journal.journalRevision() > 0, 'reopen deleted');
      return 'deleted-reopened';
    }
    await verifyCurrent();
    return 'reopened';
  }
  check(journal.journalRevision() === 0 && !journal.journalSnapshot().finds.length, 'fresh QA data only');
  await journal.updateSettings({ saveLocation: false });
  const image = new File(Paths.cache, 'fixture.png');
  await fs.writeAsStringAsync(image.uri, fixture, {encoding:fs.EncodingType.Base64});
  const find = await journal.addFind({tempPhotoUri:image.uri, tempCloverUri:image.uri, aiDetected:false, privateOnly:true});
  await journal.updateFind(find.id,{note});
  await verifyCurrent();
  const held = await journal.leaseJournal();
  const archive = new File(Paths.document,'qa.hlbackup');
  archive.create();
  const handle = archive.open();
  try {
    await pack(JSON.stringify(held.journal), held.paths, uri=>new File(uri).bytes(), bytes=>handle.writeBytes(bytes));
  } finally { handle.close(); await held.release(); }
  check(archive.size > 0,'HLB2');
  phase.create();
  phase.write('ready');
  return 'created';
}

async function restore() {
  const previous = journal.journalGeneration();
  const outcome = await restoreBackup(async info=>info.count===1 && info.photos===2 && !info.legacy);
  if (outcome==='cancelled') return 'cancelled';
  check(previous !== journal.journalGeneration(),'switch');
  await verifyCurrent();
  new File(Paths.document,'qa-phase').write('restored');
  return 'restored';
}

async function checkExpiry() {
  const exports = Paths.cache.list().filter(file =>
    file instanceof File && /^hl-export-\d{13}-[\w-]+\.hlbackup$/.test(file.name));
  check(exports.length === 1, 'share one QA backup before checking expiry');
  const backup = exports[0];
  const stamp = Number(backup.name.split('-')[2]);
  const cutoff = stamp + 86400000;
  const expected = checksum(await backup.bytes());
  const input = new File(Paths.cache, `hl-input-${stamp}-qa.hlbackup`);
  const staging = new Directory(Paths.document, `hl-restore-${stamp}-qa`);
  const original = new File(Paths.document, 'qa.hlbackup');
  const originalHash = checksum(await original.bytes());
  check(!input.exists && !staging.exists, 'clean expiry fixtures');
  backup.copy(input);
  staging.create();
  backup.copy(new File(staging, 'test-image'));
  expireBackups(cutoff);
  check(backup.exists && checksum(await backup.bytes()) === expected, 'retained at 24h');
  check(input.exists && staging.exists, 'temporary files retained at 24h');
  expireBackups(cutoff + 1);
  check(!backup.exists && !input.exists && !staging.exists, 'temporary files expired');
  check(original.exists && checksum(await original.bytes()) === originalHash, 'original intact');
  return 'expiry-passed';
}

async function erase() {
  await verifyCurrent();
  const entry = journal.journalSnapshot().finds[0];
  await journal.deleteFind(entry.id);
  check(!new File(entry.photoUri).exists && !new File(entry.cloverUri).exists, 'unlink');
  new File(Paths.document,'qa-phase').write('deleted');
  return 'deleted';
}

function Probe() {
  const [status, set] = useState('starting');
  const [ready, setReady] = useState(false);
  const run = async fn=>{
    set('running');
    try {
      const value = await fn();
      setReady(true);
      set(value);
      console.info('HL_QA',value);
    } catch(e) {
      const error = String(e?.code || '')+' '+String(e?.message || e);
      set('failed '+error);
      console.warn('HL_QA failed',error);
    }
  };
  useEffect(()=>{ void run(prepare); },[]);
  return <View style={{flex:1, padding:40, justifyContent:'center', gap:18}}>
    <Text style={{fontSize:22}}>HelloLucky QA</Text>
    <Text testID="state" selectable>{status}</Text>
    {ready && status!=='running' && <>
      <Button title="Restore QA backup" onPress={()=>run(restore)}/>
      <Button title="Delete QA record" onPress={()=>run(erase)}/>
      <Button title="Open QA share" onPress={()=>run(async()=>{await exportBackup();return 'share-returned';})}/>
      <Button title="Check QA expiry" onPress={()=>run(checkExpiry)}/>
    </>}
  </View>;
}
registerRootComponent(Probe);
