/** Only temporary camera files created here are eligible for cleanup. */
export async function takePhotoPair(
  shutter: () => Promise<{ path: string }>,
  signal: AbortSignal,
  discard: (path: string) => void,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  if (signal.aborted) return;
  const first = await shutter();
  let other: string | undefined;
  try {
    if (!signal.aborted) await wait(850);
    if (!signal.aborted) {
      const next = await shutter();
      if (next.path && next.path !== first.path) other = next.path;
    }
  } catch {
    // A second exposure is optional. Keep the first for the regular wide scan.
  }
  if (signal.aborted) {
    discard(first.path);
    if (other) discard(other);
    return;
  }
  return { path: first.path, other };
}
