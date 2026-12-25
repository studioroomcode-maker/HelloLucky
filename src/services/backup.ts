import { copyAsync } from 'expo-file-system/legacy';
import { Directory, File, Paths } from 'expo-file-system';
import { Image, Platform } from 'react-native';
import Share from 'react-native-share';

import { pack, space, unpack } from '../backupArchive';
import { ensure, limits } from '../backupValidation';
import { journalRevision, leaseJournal, replaceJournal } from './findsStore';
import { checksum, unique } from './durable';

async function verifyImage(file: File) {
  ensure(file.exists && file.size > 0 && file.size <= limits.photo);
  const { width, height } = await Image.getSize(file.uri);
  ensure(width > 0 && height > 0 && width * height <= 120_000_000);
}
export function expireBackups(now = Date.now()) {
  for (const dir of [Paths.cache, Paths.document]) {
    try {
      for (const item of dir.list()) {
        const stamp = /^hl-(?:export|restore|input)-(\d{13})-[\w-]+(?:\.hlbackup)?$/.exec(item.name);
        if (stamp && now - Number(stamp[1]) > 86400000) item.delete();
      }
    } catch {
      /* An expired cache should not block startup. */
    }
  }
}
export async function exportBackup() {
  const file = new File(Paths.cache, `hl-export-${Date.now()}-${unique()}.hlbackup`);
  const lease = await leaseJournal();
  let keepForRecipient = false;
  try {
    let size = 1;
    for (const path of lease.paths) {
      const p = new File(path);
      ensure(p.exists && p.size > 0 && p.size <= limits.photo);
      size += p.size;
    }
    space(size, Paths.availableDiskSpace);
    file.create();
    const handle = file.open();
    try {
      await pack(
        JSON.stringify(lease.journal),
        lease.paths,
        async (path) => {
          const image = new File(path);
          await verifyImage(image);
          const bytes = await image.bytes();
          ensure(bytes.length === image.size);
          return bytes;
        },
        (bytes) => handle.writeBytes(bytes),
      );
    } finally {
      handle.close();
    }
    const result = await Share.open({ url: file.uri, type: 'application/octet-stream', failOnCancel: false });
    // On Android the chooser can return before the receiving process opens our content URI.
    keepForRecipient = Platform.OS === 'android' && result.success && !result.dismissedAction;
  } finally {
    await lease.release();
    if (!keepForRecipient && file.exists) file.delete();
  }
}
type Summary = { legacy: boolean; count: number; photos: number };
export async function restoreBackup(
  confirm: (summary: Summary) => Promise<boolean>,
): Promise<'restored' | 'cancelled'> {
  const picked = await File.pickFileAsync().catch((error: unknown) => {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      [
        'ERR_PICKER_CANCELLED',
        'ERR_PICKER_CANCELED',
        'ERR_CANCELED',
        'ERR_CANCELLED',
        'ERR_DOCUMENT_PICKER_CANCELED',
        'ERR_FILE_PICKER_CANCELED',
      ].includes(String(error.code))
    )
      return undefined;
    throw error;
  });
  const source = Array.isArray(picked) ? picked[0] : picked;
  if (!source) return 'cancelled';
  const revision = journalRevision();
  // SAF content URIs cannot be opened by the Android RandomAccessFile implementation.
  // Only remove our copy. A user's original file may itself live in a cache directory.
  if (!source.uri.startsWith('content://')) return restoreFile(source, revision, confirm);
  const input = new File(Paths.cache, `hl-input-${Date.now()}-${unique()}.hlbackup`);
  try {
    const size = source.size;
    space(size, Paths.availableDiskSpace - size);
    await copyAsync({ from: source.uri, to: input.uri });
    ensure(input.size === size);
    return await restoreFile(input, revision, confirm);
  } finally {
    if (input.exists) input.delete();
  }
}

async function restoreFile(
  file: Pick<File, 'size' | 'open'>,
  revision: number,
  confirm: (summary: Summary) => Promise<boolean>,
): Promise<'restored' | 'cancelled'> {
  const staged = new Directory(Paths.document, `hl-restore-${Date.now()}-${unique()}`);
  const path = staged.uri.replace(/\/?$/, '/');
  space(file.size, Paths.availableDiskSpace);
  staged.create();
  try {
    const input = file.open();
    let incoming;
    try {
      incoming = await unpack(
        file.size,
        (n) =>
          (input.offset ?? 0) >= file.size
            ? new Uint8Array()
            : input.readBytes(Math.min(n, file.size - (input.offset ?? 0))),
        async (name, bytes) => {
          const image = new File(staged, name);
          image.create();
          image.write(bytes);
          ensure(image.size === bytes.length && checksum(await image.bytes()) === checksum(bytes));
          await verifyImage(image);
        },
      );
    } finally {
      input.close();
    }
    if (!(await confirm(incoming))) return 'cancelled';
    await replaceJournal(incoming.raw, path, revision);
    return 'restored';
  } finally {
    // Only clean the owned staging path. Never delete the destination generation.
    const source = new Directory(path);
    if (source.exists) source.delete();
  }
}
