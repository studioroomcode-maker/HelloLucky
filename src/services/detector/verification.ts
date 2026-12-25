/** A model/runtime failure is distinct from a confident rejection. */
export class VerificationError extends Error {
  constructor() {
    super('Could not verify the clover candidate');
  }
}

export async function verifyPair(
  readScores: () => Promise<readonly [number, number]>,
  threshold: number,
): Promise<boolean> {
  return (await readPairScore(readScores)) >= threshold;
}

export async function readPairScore(
  readScores: () => Promise<readonly [number, number]>,
  signal?: AbortSignal,
): Promise<number> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const scores = await readScores();
      if (!scores.every((p) => Number.isFinite(p) && p >= 0 && p <= 1)) {
        throw new Error('Invalid verifier output');
      }
      // Retry execution errors only. A negative verdict is final.
      return (scores[0] + scores[1]) / 2;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (attempt === 1) {
        console.warn('detector: verification failed twice', error);
        throw new VerificationError();
      }
    }
  }
  throw new VerificationError();
}
