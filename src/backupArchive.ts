import { asciiBytes, asciiJson, backupMagic, bytesText, entryHeader, readEntries } from './backupFormat';
import { ensure, limits, photoName, portable, validateBackupJournal } from './backupValidation';
import { checksum } from './services/durable';

const metadata = (value: unknown) => asciiBytes(asciiJson(value));
const describe = (name: string, bytes: Uint8Array) => ({ name, size: bytes.length, hash: checksum(bytes) });
const manifest = (records: number, entries: ReturnType<typeof describe>[]) =>
  metadata({ format: 2, records, photos: entries.length - 1, entries });
export function space(bytes: number, available: number) {
  ensure(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= limits.total && available > bytes + 2 * limits.metadata);
}
export async function pack(
  raw: string,
  paths: string[],
  read: (path: string) => Promise<Uint8Array>,
  write: (bytes: Uint8Array) => void,
) {
  const journal = portable(raw);
  const expected = validateBackupJournal(JSON.stringify(journal)).files;
  const entries: ReturnType<typeof describe>[] = [];
  let total = 4;
  function put(name: string, bytes: Uint8Array, limit: number) {
    ensure(bytes.length && bytes.length <= limit);
    const header = entryHeader(name, bytes.length);
    total += bytes.length + header.length;
    ensure(total <= limits.total);
    write(header);
    write(bytes);
  }
  write(backupMagic(2));
  const data = metadata(journal);
  put('data.json', data, limits.metadata);
  entries.push(describe('data.json', data));
  for (const path of paths) {
    const base = photoName(path);
    ensure(expected.delete(base));
    const bytes = await read(path);
    put('finds/' + base, bytes, limits.photo);
    entries.push(describe('finds/' + base, bytes));
  }
  ensure(expected.size === 0);
  const info = manifest(journal.finds.length, entries);
  put('manifest.json', info, limits.metadata);
  put('complete', asciiBytes(checksum(info)), 64);
}
export async function unpack(
  size: number,
  read: (n: number) => Uint8Array,
  stage: (name: string, data: Uint8Array) => Promise<void>,
) {
  let version: number = 1,
    raw = '',
    info: Uint8Array | undefined,
    footer = '';
  const entries: ReturnType<typeof describe>[] = [];
  const files = new Set<string>();
  for (const { name, data } of readEntries(read, size, (n) => {
    version = n;
  })) {
    if (name === 'auth.json') continue; // Ignore legacy credentials, including on an anonymous installation.
    if (name === 'manifest.json') {
      info = data;
      continue;
    }
    if (name === 'complete') {
      footer = bytesText(data);
      continue;
    }
    entries.push(describe(name, data));
    if (name === 'data.json') raw = bytesText(data);
    else {
      const base = photoName(name);
      files.add(base);
      await stage(base, data);
    }
  }
  const { journal, files: required } = validateBackupJournal(raw);
  ensure(required.size === files.size && [...files].every((name) => required.has(name)));
  if (version === 2)
    ensure(info && checksum(info) === footer && checksum(manifest(journal.finds.length, entries)) === footer);
  return { raw: JSON.stringify(portable(raw)), legacy: version === 1, count: journal.finds.length, photos: files.size };
}
