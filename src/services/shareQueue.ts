import { durable, serial } from './durable';

export type MapJob = {
  op: string;
  owner: string;
  pin?: string;
  find?: string;
  generation: string;
  post?: string;
  auto?: boolean;
  phase: 'preparing' | 'publishing' | 'cancel' | 'withdraw' | 'all';
  attempts?: number;
  next?: number;
  failure?: 'network' | 'permission';
};
const state = durable<MapJob[]>('map-jobs', (raw) => {
  const rows = JSON.parse(raw);
  if (
    !Array.isArray(rows) ||
    rows.some(
      (j) =>
        !j.owner ||
        !j.op ||
        !j.generation ||
        !['preparing', 'publishing', 'withdraw', 'all', 'cancel'].includes(j.phase) ||
        (j.phase !== 'all' && !j.pin),
    )
  )
    throw Error('Invalid map jobs');
  return rows;
});
const write = serial();
const listeners = new Set<() => void>();
export function watchQueue(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
export function jobs(change?: (rows: MapJob[]) => MapJob[]) {
  return write(async () => {
    const saved = await state.open();
    const current = saved?.value ?? [];
    const next = change ? change(current) : current;
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await state.write((saved?.revision ?? 0) + 1, next);
      listeners.forEach((fn) => fn());
    }
    return next;
  });
}
export const isPost = (j: MapJob) => j.phase === 'preparing' || j.phase === 'publishing';
export const cancelJob = (j: MapJob): MapJob => ({ ...j, phase: 'cancel', next: 0, failure: undefined });
export const finishJob = (id: string, phase: MapJob['phase']) =>
  jobs((rows) => rows.filter((j) => j.op !== id || j.phase !== phase));
export const worker = serial();
