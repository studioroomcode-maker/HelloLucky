/** Local ring buffer. Never accept error objects, free text, URIs, identifiers or request bodies. */
type Operation = 'startup' | 'render' | 'runtime' | 'journal' | 'sharing' | 'mail' | 'camera' | 'push' | 'journey';
type Failure = 'unavailable' | 'write' | 'unexpected' | 'timeout' | 'denied';
type Entry = { operation: Operation; failure: Failure; elapsedMs: number };
const entries: Entry[] = [];
const listeners = new Set<() => void>();
export function diagnose(operation: Operation, failure: Failure, elapsedMs = 0) {
  entries.push({ operation, failure, elapsedMs: Math.min(3600000, Math.max(0, Math.round(elapsedMs))) });
  if (entries.length > 32) entries.shift();
  if (operation === 'runtime') listeners.forEach((fn) => fn());
}
export function watchFatal(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function diagnosticReport(version: string) {
  return JSON.stringify({ version, entries });
}
