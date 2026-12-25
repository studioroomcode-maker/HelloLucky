import { DETECTOR } from '../../config/detector';
import { loadDetector } from './model';
import { alignCandidate, grayView } from './pairAlignment';
import { cloverSquare, iou, mergeBoxes, samePlant, tilePlan, toModelInput, type FractionBox } from './tiles';
import { loadUpright, verifyCrop, wideScan, type WideCandidate, type WideResult } from './wideScan';
import { decodeYolo } from './yoloDecode';
import type { PhotoScope } from './scanLifecycle';

type Photo = Awaited<ReturnType<typeof loadUpright>>;
type Progress = (step: 'wide' | 'zoom' | 'match', done: number, total: number) => void;
type Window = { left: number; top: number; side: number };
// Only the local replay provides this callback. Never collect camera data from the UI.
type Trace = (stage: string, boxes: WideCandidate[]) => void;

const SIZE = DETECTOR.inputSize;
const MAX_NEW = 4;
const MAX_EXISTING = 2;
const MIN_VERIFIER = 0.85;
// The extra pass is for small clovers only. Keep the original path for close-ups.
const MAX_SMALL_FRACTION = 0.08;

function check(signal: AbortSignal) {
  if (signal.aborted) throw new Error('Scan cancelled');
}

/** Use 4 overlapping squares on small square photos, native-scale tiles on 12 MP.
 * Cap work for very large sensors and reject non-camera aspect ratios. */
export function zoomWindows(width: number, height: number): Window[] {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  if (short < 192 || long > 2 * short) return [];
  const side = Math.max(Math.ceil(long / 4.35), Math.min(SIZE, Math.round(short * 2 / 3)));
  return tilePlan(width, height, side).map(({ x, y }) => ({ left: x, top: y, side }));
}

async function detectWindow(photo: Photo, window: Window, model: Awaited<ReturnType<typeof loadDetector>>, signal: AbortSignal) {
  check(signal);
  const { left, top, side } = window;
  const crop = await photo.cropAsync(left, top, left + side, top + side);
  const tile = side === SIZE ? crop : await crop.resizeAsync(SIZE, SIZE);
  const input = toModelInput(await tile.toRawPixelDataAsync(), SIZE);
  check(signal);
  const [out] = await model.run([input.buffer as ArrayBuffer]);
  check(signal);
  const scale = side / SIZE;
  return decodeYolo(new Float32Array(out), { ...DETECTOR.decode, maxBoxes: 20 })
    .filter((b) => b.confidence >= DETECTOR.tracker.minLockConfidence && b.x >= 0 && b.x < SIZE && b.y >= 0 && b.y < SIZE)
    .map((b) => ({
      x: (left + b.x * scale) / photo.width,
      y: (top + b.y * scale) / photo.height,
      width: b.width * scale / photo.width,
      height: b.height * scale / photo.height,
      confidence: b.confidence,
    }));
}

async function thumbnail(image: Photo) {
  const scale = 192 / Math.min(image.width, image.height);
  const small = await image.resizeAsync(Math.round(image.width * scale), Math.round(image.height * scale));
  return grayView(await small.toRawPixelDataAsync());
}

/** The first photo owns all displayed coordinates. The second can only corroborate
 * a candidate, never move one or put its own unregistered detections on the first. */
async function corroborate(base: WideResult, first: Photo, secondPath: string, progress: Progress, signal: AbortSignal, trace?: Trace) {
  const windows = zoomWindows(first.width, first.height);
  if (!windows.length) return { ...base, incomplete: true };
  const model = await loadDetector();
  const zoomed: WideCandidate[] = [];
  for (const [index, window] of windows.entries()) {
    check(signal);
    progress('zoom', index, windows.length);
    zoomed.push(...await detectWindow(first, window, model, signal));
  }
  // Do not double-count accepted boxes, retry a veto, or let a low-score neighbor replace one.
  const smallLimit = MAX_SMALL_FRACTION * Math.min(first.width, first.height);
  const fresh = mergeBoxes(zoomed).filter((b) =>
    Math.max(b.width * first.width, b.height * first.height) <= smallLimit &&
    !base.reviewed.some((prev) => samePlant(b, prev)));
  trace?.('fresh', fresh);
  const extra: WideCandidate[] = [];
  let inspected = 0;
  for (const b of fresh.slice(0, 2 * MAX_NEW)) {
    check(signal);
    inspected++;
    if (extra.some((prev) => samePlant(b, prev))) continue;
    if (await verifyCrop(first, b, MIN_VERIFIER, signal)) extra.push(b);
    if (extra.length === MAX_NEW) break;
  }
  const candidates = [...base.candidates];
  trace?.('verified', extra);
  const targets = [...candidates.slice(0, MAX_EXISTING), ...extra];
  const incomplete = candidates.length > MAX_EXISTING || inspected < fresh.length;
  if (!targets.length) return { ...base, incomplete };
  check(signal);
  const a = await thumbnail(first);
  check(signal);
  const second = await loadUpright(secondPath);
  check(signal);
  if (second.width !== first.width || second.height !== first.height) return { ...base, incomplete: true };
  const b = await thumbnail(second);
  const used: FractionBox[] = [];
  for (const [index, target] of targets.entries()) {
    check(signal);
    progress('match', index, targets.length);
    const expected = alignCandidate(a, b, target);
    if (!expected) continue;
    const added = extra.includes(target);
    if (added) trace?.('aligned', [target]);
    // Preserve the scale where the small plant was detected. A 3x-box window
    // removes most of the surrounding patch and can make the detector lose it.
    const side = windows[0].side;
    const window = added ? {
      left: Math.max(0, Math.min(second.width - side, Math.round(expected.x * second.width - side / 2))),
      top: Math.max(0, Math.min(second.height - side, Math.round(expected.y * second.height - side / 2))),
      side,
    } : cloverSquare(expected, second.width, second.height, 3);
    const boxes = await detectWindow(second, window, model, signal);
    const match = boxes.filter((box) => iou(box, expected) >= 0.50 && !used.some((prev) => samePlant(prev, box)));
    // When the other view cannot disambiguate neighboring plants, withhold the hint.
    if (match.length !== 1) continue;
    if (added) trace?.('detected', [target]);
    if (!(await verifyCrop(second, match[0], MIN_VERIFIER, signal))) continue;
    used.push(match[0]);
    const paired = { ...target, otherView: match[0] };
    if (index < Math.min(base.candidates.length, MAX_EXISTING)) candidates[index] = paired;
    else candidates.push(paired);
  }
  return { ...base, candidates, incomplete };
}

export async function pairScan(path: string, secondPath: string, progress: Progress, signal: AbortSignal, trace?: Trace, files?: PhotoScope): Promise<WideResult> {
  check(signal);
  const first = await loadUpright(path);
  check(signal);
  const base = await wideScan(path, (done, total) => progress('wide', done, total), 'standard', signal, first, undefined, files);
  check(signal);
  trace?.('original', base.candidates);
  if (base.incomplete || path === secondPath) return { ...base, incomplete: true };
  try {
    const result = await corroborate(base, first, secondPath, progress, signal, trace);
    check(signal);
    return result;
  } catch (error) {
    check(signal);
    console.warn('pair: optional comparison unavailable', error);
    return { ...base, incomplete: true };
  }
}
