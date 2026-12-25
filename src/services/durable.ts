import * as fs from 'expo-file-system/legacy';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export function serial() {
  let tail = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const result = tail.then(job);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

export const unique = () => Date.now().toString(36) + '-' + (Math.random().toString(36).slice(2) || '0');
export const isUniqueName = (value: string) => /^[0-9a-z]{8,11}-[0-9a-z]{1,24}$/.test(value);
export const checksum = (input: Uint8Array | string) => bytesToHex(sha256(input));

type State<T> = { revision: number; value: T };
export function durable<T>(name: string, decode: (raw: string) => T) {
  const slot = (index: number) => fs.documentDirectory + name + '.' + index;
  async function read(i: number) {
    const path = slot(i);
    if (!(await fs.getInfoAsync(path)).exists) return null;
    // An I/O error is not proof of corruption. Never elect an older copy on a read failure.
    const raw = await fs.readAsStringAsync(path);
    try {
      const { revision, body, hash } = JSON.parse(raw);
      if (
        !Number.isSafeInteger(revision) ||
        revision <= 0 ||
        typeof body !== 'string' ||
        checksum(revision + '\n' + body) !== hash
      )
        throw Error('Invalid snapshot');
      return { revision, value: decode(body) };
    } catch {
      return 'invalid' as const;
    }
  }
  async function inspect() {
    const candidates = await Promise.all([read(0), read(1)]);
    const valid = candidates
      .filter((s): s is State<T> => !!s && s !== 'invalid')
      .sort((a, b) => b.revision - a.revision);
    const damaged = candidates.includes('invalid');
    if (!valid.length && damaged) throw Error('Recovery required');
    return { valid, damaged };
  }
  async function open(): Promise<State<T> | null> {
    return (await inspect()).valid[0] ?? null;
  }
  async function cleanTemps(entries: string[]) {
    for (const entry of entries) {
      const prefix = [name + '.0.tmp-', name + '.1.tmp-'].find((prefix) => entry.startsWith(prefix));
      if (!prefix || !isUniqueName(entry.slice(prefix.length))) continue;
      const path = fs.documentDirectory + entry;
      try {
        const info = await fs.getInfoAsync(path);
        if (info.exists && !info.isDirectory) await fs.deleteAsync(path, { idempotent: true });
      } catch {
        // A later healthy startup can retry without blocking reads.
      }
    }
  }
  async function write(revision: number, value: T) {
    const body = JSON.stringify(value);
    decode(body);
    const text = JSON.stringify({ revision, body, hash: checksum(revision + '\n' + body) });
    const target = slot(revision % 2);
    const tmp = target + '.tmp-' + unique();
    try {
      await fs.writeAsStringAsync(tmp, text);
      if ((await fs.readAsStringAsync(tmp)) !== text) throw Error('Incomplete write');
      await fs.deleteAsync(target, { idempotent: true });
      try {
        await fs.moveAsync({ from: tmp, to: target });
      } catch (e) {
        if (!(await fs.getInfoAsync(target)).exists || (await fs.readAsStringAsync(target)) !== text) throw e;
      }
      const committed = await read(revision % 2);
      if (!committed || committed === 'invalid' || committed.revision !== revision)
        throw Error('Commit verification failed');
      return committed;
    } finally {
      await fs.deleteAsync(tmp, { idempotent: true }).catch(() => {});
    }
  }
  return { cleanTemps, inspect, open, write };
}
