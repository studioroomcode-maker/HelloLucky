import type { SelectedView } from './bestView';
import type { FractionBox } from './tiles';

type ShutterChecks<T> = {
  signal: AbortSignal;
  original: string;
  live?: FractionBox;
  selected?: SelectedView<T>;
  checkPhoto: (path: string, live?: FractionBox) => Promise<FractionBox | undefined>;
  exportView: (view: SelectedView<T>) => Promise<string>;
  recheck: (path: string, target: FractionBox) => Promise<FractionBox | undefined>;
  save: (path: string, detected: boolean, box: FractionBox) => Promise<string>;
  discard: (path: string) => void;
};

/** Never let an optional check change or delay saving an already verified photo. */
export async function chooseShutterPhoto<T>(job: Omit<ShutterChecks<T>, 'save'>) {
  const { signal, original, live, selected } = job;
  if (signal.aborted) return;
  const box = await job.checkPhoto(original, live);
  if (signal.aborted) return;
  if (box) return { path: original, box };
  if (!selected) return;

  const path = await job.exportView(selected);
  let chosen = false;
  try {
    if (signal.aborted) return;
    const match = await job.recheck(path, selected.box);
    if (!signal.aborted && match) {
      chosen = true;
      return { path, box: match };
    }
  } finally {
    if (!chosen) job.discard(path);
  }
}

export async function confirmShutter<T>(job: ShutterChecks<T>): Promise<string | undefined> {
  const chosen = await chooseShutterPhoto(job);
  if (!chosen) return;
  try {
    if (!job.signal.aborted) return await job.save(chosen.path, true, chosen.box);
  } finally {
    if (chosen.path !== job.original) job.discard(chosen.path);
  }
}
