export function checkScan(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Scan cancelled');
}

/** The UI can stop waiting while the outstanding native job still owns the interpreter. */
export function createInferenceGate(
  setOwner: (id: number) => void,
  liveRunning: () => boolean,
  admissionMs = 2500,
  taskMs = 90000,
) {
  let owner = 0;
  let nextId = 0;
  return async function run<T>(outer: AbortSignal, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const deadline = Date.now() + admissionMs;
    while (owner) {
      checkScan(outer);
      if (Date.now() >= deadline) throw new Error('Detector is still busy');
      await new Promise<void>((resolve) => setTimeout(resolve, 12));
    }
    checkScan(outer);
    const id = ++nextId;
    owner = id;
    setOwner(id);
    const controller = new AbortController();
    let stop: ReturnType<typeof setTimeout>;
    let cancel: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      cancel = () => {
        controller.abort();
        reject(new Error('Scan cancelled'));
      };
      outer.addEventListener('abort', cancel, { once: true });
      stop = setTimeout(() => {
        controller.abort();
        reject(new Error('Detector timed out'));
      }, taskMs);
    });
    const working = (async () => {
      try {
        while (liveRunning()) {
          checkScan(controller.signal);
          if (Date.now() >= deadline) throw new Error('Live detector did not finish');
          await new Promise<void>((resolve) => setTimeout(resolve, 12));
        }
        checkScan(controller.signal);
        const result = await task(controller.signal);
        checkScan(controller.signal);
        return result;
      } finally {
        // A timed-out model call may still be running. Only its actual completion unlocks it.
        setOwner(0);
        owner = 0;
      }
    })();
    try {
      return await Promise.race([working, interrupted]);
    } finally {
      clearTimeout(stop!);
      outer.removeEventListener('abort', cancel!);
    }
  };
}

export const photoUri = (path: string) => path.startsWith('file://') ? path : `file://${path}`;

/** Only paths returned by the native operation that created them may be registered. */
export function createPhotoScope(remove: (uri: string) => void) {
  const files = new Set<string>();
  let holds = 1;
  const releaseHold = () => {
    if (--holds) return;
    files.forEach(remove);
    files.clear();
  };
  const hold = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseHold();
    };
  };
  return {
    own(path: string) {
      if (!path) return path;
      const uri = photoUri(path);
      if (holds) files.add(uri);
      else remove(uri);
      return path;
    },
    retain() {
      if (!holds) throw new Error('Temporary photos already released');
      holds++;
      return hold();
    },
    release: hold(),
  };
}

export type PhotoScope = ReturnType<typeof createPhotoScope>;

/** Each ticket names a specific capture. Route parameters cannot register any files. */
export function createPhotoHandoffs(timeoutMs = 30000) {
  let serial = 0;
  const pending = new Map<string, {
    paths: { path: string; other?: string };
    files: PhotoScope;
    release: () => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  function forget(id: string) {
    const found = pending.get(id);
    if (!found) return;
    pending.delete(id);
    clearTimeout(found.timer);
    found.release();
  }
  return {
    offer(paths: { path: string; other?: string }, files: PhotoScope) {
      const id = `${Date.now()}-${++serial}`;
      pending.set(id, { paths, files, release: files.retain(), timer: setTimeout(() => forget(id), timeoutMs) });
      return { id, cancel: () => forget(id) };
    },
    claim(id: string | undefined, path: string, other?: string) {
      const found = id ? pending.get(id) : undefined;
      if (!found || found.paths.path !== path || found.paths.other !== other) return;
      const release = found.files.retain();
      // Defer forgetting an accepted ticket until the effect can be replayed in development.
      clearTimeout(found.timer);
      found.timer = setTimeout(() => forget(id!), 0);
      return { files: found.files, release };
    },
  };
}
