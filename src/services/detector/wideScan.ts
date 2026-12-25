/**
 * Wide scan: one high-resolution photo, cut into overlapping 960 tiles and run through the same detector.
 * In a 12 MP photo taken 30–50 cm above a patch a four-leaf covers ~10–15% of a tile instead of the
 * 5–8% it gets in the live preview, which is where the live detector is weakest.
 */
import * as FileSystem from 'expo-file-system/legacy';
import { Images } from 'react-native-nitro-image';

import { DETECTOR } from '../../config/detector';
import type { CloverDetectionBox } from '../detectionTracker';
import { exifRotation } from './exif';
import { readFocusResponses, type FocusWindow } from './focus';
import { chooseFocusTiles, supportsFocus } from './focusRefine';
import {
  fieldTrialEnabled, independentTrialEnabled, loadDetector, loadFieldVerifier,
  loadIndependentVerifier, loadRankedDetector, loadVerifier, rankedTrialEnabled,
} from './model';
import { cloverSquare, iou, mergeBoxes, nearLive, photoWindow, samePlant, tilePlan, toModelInput, type FractionBox } from './tiles';
import { decodeYolo } from './yoloDecode';
import { checkScan, photoUri, type PhotoScope } from './scanLifecycle';
import { readPairScore, VerificationError } from './verification';

/** Photo is scaled to ~2/3 first: 4032×3024 → 12 tiles of 960, about 1–2 s on a recent phone. */
const SCALE = 2 / 3;

type UprightImage = Awaited<ReturnType<typeof loadUpright>>;

/** A candidate in the upright photo, as fractions (0–1) so any view size can draw it. */
export type WideCandidate = FractionBox & { confidence: number; otherView?: FractionBox; focusTrial?: true };

/** Candidates plus the exact upright image they were found in (shown and saved, so boxes always line up). */
export type WideResult = {
  candidates: WideCandidate[];
  uri: string;
  incomplete: boolean;
  recovered: boolean;
  // Include verifier vetoes so a later optional scan cannot override them.
  reviewed: FractionBox[];
};

/** Reads just the JPEG header and returns the clockwise turn its EXIF asks for. */
export async function photoRotation(uri: string) {
  const head = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64, position: 0, length: 65536 });
  return exifRotation(Uint8Array.from(globalThis.atob(head), (c) => c.charCodeAt(0)));
}

/** Loads a photo (path or file://) upright, as the user saw it. */
export async function loadUpright(path: string) {
  const uri = path.startsWith('file://') ? path : `file://${path}`;
  const image = await Images.loadFromFileAsync(uri.replace(/^file:\/\//, ''));
  // The camera writes sensor-landscape pixels plus an EXIF turn; the decoder ignores EXIF, so apply it here.
  // With outputOrientation="preview" that turn always matches what the user saw on screen.
  const rotation = await photoRotation(uri);
  return rotation ? image.rotateAsync(rotation) : image;
}

/**
 * Stage-2 crop classifier: inspects a tight 1.5× close-up around `box` at 0° and 180°
 * and checks the mean score. Loading lazily lets a failed model load retry on demand.
 */
function readCropScore(image: UprightImage, box: FractionBox, load = loadVerifier, quarterTurn = false, signal?: AbortSignal) {
  return readPairScore(async () => {
    checkScan(signal);
    const verifier = await load();
    const { inputSize, cropPad } = DETECTOR.verifier;
    const rect = cloverSquare(box, image.width, image.height, cropPad);
    const patch = await (await image.cropAsync(rect.left, rect.top, rect.left + rect.side, rect.top + rect.side)).resizeAsync(
      inputSize,
      inputSize,
    );
    const crop = quarterTurn ? await patch.rotateAsync(90) : patch;
    const input0 = toModelInput(await crop.toRawPixelDataAsync(), inputSize);
    checkScan(signal);
    const [out0] = await verifier.run([input0.buffer as ArrayBuffer]);
    checkScan(signal);
    const rotated = await crop.rotateAsync(180);
    const input180 = toModelInput(await rotated.toRawPixelDataAsync(), inputSize);
    checkScan(signal);
    const [out180] = await verifier.run([input180.buffer as ArrayBuffer]);
    checkScan(signal);
    return [new Float32Array(out0)[0], new Float32Array(out180)[0]];
  }, signal);
}

export async function verifyCrop(image: UprightImage, box: FractionBox, threshold: number = DETECTOR.verifier.minProbability, signal?: AbortSignal): Promise<boolean> {
  return (await readCropScore(image, box, loadVerifier, false, signal)) >= threshold;
}

async function fieldAgrees(image: UprightImage, box: FractionBox, signal?: AbortSignal) {
  const { inputSize, cropPad } = DETECTOR.verifier;
  const verifier = await loadFieldVerifier();
  const { left, top, side } = cloverSquare(box, image.width, image.height, cropPad);
  const crop = await (await image.cropAsync(left, top, left + side, top + side)).resizeAsync(inputSize, inputSize);
  for (const angle of [0, 180, 90, 270] as const) {
    const view = angle === 0 ? crop : await crop.rotateAsync(angle);
    const input = toModelInput(await view.toRawPixelDataAsync(), inputSize);
    checkScan(signal);
    const [output] = await verifier.run([input.buffer as ArrayBuffer]);
    checkScan(signal);
    const values = new Float32Array(output);
    if (values.length !== 1 || !(values[0] >= 0.5 && values[0] <= 1)) return false;
  }
  return true;
}

type RankedObservation = { selected: number; inspected: number; box?: FractionBox; agreement?: FractionBox };

/**
 * Second look at a shutter photo, so a find is judged on what was actually saved: a live lock can be a passing
 * false hit (grass flickering by while walking). Looks close up around the `live` lock first, then at the window
 * the live scanner saw, and vets the result with the Stage-2 crop classifier to drop clear three-leaf lookalikes.
 */
export async function findInPhoto(
  path: string,
  live?: FractionBox,
  observeRank?: (result: RankedObservation) => void,
  signal?: AbortSignal,
): Promise<FractionBox | undefined> {
  return inspectPhoto(path, live, false, observeRank, signal);
}

/** A video recovery must redetect the exact tracked plant on the JPEG we will save. */
export function recheckVideoFrame(path: string, target: FractionBox, signal?: AbortSignal) {
  return inspectPhoto(path, target, true, undefined, signal);
}

async function inspectPhoto(
  path: string,
  live: FractionBox | undefined,
  recovery: boolean,
  observeRank?: (result: RankedObservation) => void,
  signal?: AbortSignal,
): Promise<FractionBox | undefined> {
  checkScan(signal);
  const model = await loadDetector();
  checkScan(signal);
  const image = await loadUpright(path);
  const { width, height } = image;
  const size = DETECTOR.inputSize;
  const candidates = async ({ left, top, side }: { left: number; top: number; side: number }, detector = model) => {
    checkScan(signal);
    const square = await (await image.cropAsync(left, top, left + side, top + side)).resizeAsync(size, size);
    const input = toModelInput(await square.toRawPixelDataAsync(), size);
    checkScan(signal);
    const [output] = await detector.run([input.buffer as ArrayBuffer]);
    checkScan(signal);
    const k = side / size;
    return decodeYolo(new Float32Array(output), DETECTOR.decode)
      .filter((b) => b.confidence >= DETECTOR.tracker.minLockConfidence)
      .map((b) => ({
        confidence: b.confidence,
        box: { x: (left + b.x * k) / width, y: (top + b.y * k) / height, width: (b.width * k) / width, height: (b.height * k) / height },
      }));
  };
  const look = async (window: ReturnType<typeof photoWindow>) => {
    const found = await candidates(window);
    if (!live) return found[0];
    if (recovery) {
      // No hand movement to allow for here. The box and the pixels came from the same frame.
      return found.find((hit) => hit.confidence >= DETECTOR.wideRecovery.minConfidence && iou(hit.box, live) >= 0.5);
    }
    const selected = nearLive(found.map((b) => b.box), live, width, height);
    return found.find((b) => b.box === selected);
  };
  // ~3× the lock puts the clover at ~30% of the input: in a paired eval (2026-10-29) that confirmed 56% of four-leafs
  // vs 22% at the live scale, with the same 3% three-leaf false rate. The wide window catches a hand that moved.
  const hit = (live && (await look(cloverSquare(live, width, height, 3)))) ?? (await look(photoWindow(width, height, live)));
  // Developer-only shadow comparison. Never use a trial selection as a shutter result.
  const compareRanks = !live && rankedTrialEnabled();
  if (compareRanks) {
    try {
      const fresh = (await candidates(photoWindow(width, height), await loadRankedDetector())).slice(0, 2);
      let best = 0;
      const result: RankedObservation = { inspected: fresh.length, selected: 0 };
      for (const [index, candidate] of fresh.entries()) {
        const score = await readCropScore(image, candidate.box, loadIndependentVerifier, false, signal);
        const rank = candidate.confidence * score;
        if (!result.agreement && candidate.confidence >= .75 && score >= .85
          && (await readCropScore(image, candidate.box, loadVerifier, false, signal)) >= .75) {
          result.agreement = candidate.box;
        }
        if (score >= 0.50 && rank > best) {
          best = rank;
          result.selected = index + 1;
          result.box = candidate.box;
        }
      }
      if (observeRank) observeRank(result);
      else console.info('detector: shadow rank', result.selected, 'of', result.inspected, 'agreement', !!result.agreement);
    } catch {
      checkScan(signal);
      console.warn('detector: ranked comparison unavailable');
    }
  }
  if (!hit) return undefined;
  if (recovery) return (await verifyCrop(image, hit.box, DETECTOR.wideRecovery.minProbability, signal)) ? hit.box : undefined;
  // This trial replaces the classifier for the unlocked shutter. Neither an
  // acceptance nor a veto from the old classifier enters its decision.
  if (!live && !compareRanks && independentTrialEnabled()) {
    return (await readCropScore(image, hit.box, loadIndependentVerifier, false, signal)) >= 0.50 ? hit.box : undefined;
  }
  const score = await readCropScore(image, hit.box, loadVerifier, false, signal);
  if (score >= DETECTOR.verifier.minProbability) return hit.box;
  // Field trial covers rejected top boxes on stills without a live lock only.
  if (live || compareRanks || hit.confidence < 0.75 || score < 0.10 || score >= 0.25 || !fieldTrialEnabled()) return undefined;
  const zoom = cloverSquare(hit.box, width, height, 3);
  if (zoom.side >= Math.min(width, height)) return undefined;
  try {
    if (!(await fieldAgrees(image, hit.box, signal))) return undefined;
    const confirmed = (await candidates(zoom)).some((b) => b.confidence >= 0.6 && iou(b.box, hit.box) >= 0.5);
    return confirmed ? hit.box : undefined;
  } catch (error) {
    checkScan(signal);
    console.warn('detector: optional field check unavailable', error);
    return undefined;
  }
}

/** Experimental detail scan. A weak signal can select a crop, never an output. */
async function extraFocus(
  image: UprightImage,
  model: Awaited<ReturnType<typeof loadDetector>>,
  reviewed: FractionBox[],
  check: () => void,
  signal?: AbortSignal,
) {
  const { width, height } = image;
  const size = DETECTOR.inputSize;
  const detect = async ({ left, top, side }: FocusWindow) => {
    check();
    const crop = await image.cropAsync(left, top, left + side, top + side);
    const view = await crop.resizeAsync(size, size);
    const input = toModelInput(await view.toRawPixelDataAsync(), size);
    check();
    const [out] = await model.run([input.buffer as ArrayBuffer]);
    check();
    const raw = new Float32Array(out);
    if (raw.length !== 6 * DETECTOR.decode.numAnchors) throw new Error('Unexpected focus output');
    return raw;
  };
  const full = photoWindow(width, height);
  const hints = readFocusResponses(await detect(full), full);
  const windows = chooseFocusTiles(hints, full);
  const extra: WideCandidate[] = [];
  for (const window of windows) {
    const detections = decodeYolo(await detect(window), { ...DETECTOR.decode, maxBoxes: 8 });
    const scale = window.side / size;
    for (const b of detections) {
      if (!(b.x >= 0 && b.x < size && b.y >= 0 && b.y < size)) continue;
      const x = window.left + b.x * scale, y = window.top + b.y * scale;
      const w = b.width * scale, h = b.height * scale;
      if (!supportsFocus({ x, y, width: w, height: h, four: b.confidence }, hints, full.side)) continue;
      const box = { x: x / width, y: y / height, width: w / width, height: h / height };
      if (reviewed.some(old => samePlant(old, box))) continue;
      reviewed.push(box);
      check();
      // Only new suggestions need both rotation pairs. Never veto a prior result.
      if (!(await verifyCrop(image, box, .95, signal))) continue;
      check();
      if (await readCropScore(image, box, loadVerifier, true, signal) >= .95) {
        extra.push({ ...box, confidence: b.confidence, focusTrial: true });
      }
      check();
    }
  }
  return extra;
}

export async function wideScan(
  path: string,
  onProgress: (done: number, total: number) => void,
  mode: 'standard' | 'detail' = 'standard',
  signal?: AbortSignal,
  source?: UprightImage,
  focus?: { previouslyReviewed: FractionBox[] },
  files?: PhotoScope,
): Promise<WideResult> {
  const checkActive = () => checkScan(signal);
  checkActive();
  const model = await loadDetector();
  checkActive();
  const original = source ?? await loadUpright(path);
  checkActive();
  const image = mode === 'detail'
    ? original
    : await original.resizeAsync(Math.round(original.width * SCALE), Math.round(original.height * SCALE));
  const { width, height } = image;
  const size = DETECTOR.inputSize;
  const tiles = tilePlan(width, height, size);

  const detectTile = async (source: UprightImage, x: number, y: number) => {
    checkActive();
    const tile = await source.cropAsync(x, y, Math.min(source.width, x + size), Math.min(source.height, y + size));
    const input = toModelInput(await tile.toRawPixelDataAsync(), size);
    checkActive();
    const [output] = await model.run([input.buffer as ArrayBuffer]);
    checkActive();
    return decodeYolo(new Float32Array(output), { ...DETECTOR.decode, maxBoxes: 20 })
      .map((box) => ({ ...box, x: box.x + x, y: box.y + y }));
  };
  const found: CloverDetectionBox[] = [];
  for (let i = 0; i < tiles.length; i++) {
    checkActive();
    onProgress(i, tiles.length);
    found.push(...(await detectTile(image, tiles[i].x, tiles[i].y)));
  }
  const stage1 = mergeBoxes(found)
    .filter((b) => b.confidence >= DETECTOR.tracker.minLockConfidence)
    .map((b) => ({ x: b.x / width, y: b.y / height, width: b.width / width, height: b.height / height, confidence: b.confidence }));
  const candidates: WideCandidate[] = [];
  const reviewed: FractionBox[] = [...stage1];
  let incomplete = false;
  for (const cand of stage1) {
    checkActive();
    try {
      if (await verifyCrop(original, cand, undefined, signal)) candidates.push(cand);
    } catch (error) {
      if (!(error instanceof VerificationError)) throw error;
      incomplete = true;
    }
  }
  checkActive();
  if (incomplete && !candidates.length) throw new VerificationError();
  // No extra call after a verifier veto. Never replace or reorder existing hits.
  if (mode === 'standard' && stage1.length === 0) {
    const { width: w, height: h } = original;
    const x = Math.max(0, Math.floor((w - size) / 2));
    const y = Math.max(0, Math.floor((h - size) / 2));
    try {
      const [best] = await detectTile(original, x, y);
      const gate = DETECTOR.wideRecovery;
      if (best && best.confidence >= gate.minConfidence &&
          best.x >= x && best.x < Math.min(w, x + size) && best.y >= y && best.y < Math.min(h, y + size)) {
        const candidate = { x: best.x / w, y: best.y / h, width: best.width / w, height: best.height / h, confidence: best.confidence };
        reviewed.push(candidate);
        if (await verifyCrop(original, candidate, gate.minProbability, signal)) candidates.push(candidate);
      }
    } catch (error) {
      checkActive();
      // The regular pass succeeded. The user can still request the full scan.
      console.warn('wide: native center check failed', error);
      incomplete = true;
    }
    checkActive();
  }
  if (mode === 'detail' && focus && !incomplete) {
    try {
      const seen = [...focus.previouslyReviewed, ...reviewed];
      const extra = await extraFocus(original, model, seen, checkActive, signal);
      checkActive();
      reviewed.push(...seen.slice(focus.previouslyReviewed.length + reviewed.length));
      candidates.push(...extra);
    } catch {
      checkActive();
      incomplete = true;
      console.warn('wide: optional focus comparison unavailable');
    }
  }
  onProgress(tiles.length, tiles.length);
  checkActive();
  const file = await image.saveToTemporaryFileAsync('jpg', 92);
  files?.own(file);
  checkActive();
  const recovered = stage1.length === 0 && candidates.some(b => !b.focusTrial);
  return { candidates, reviewed, incomplete, recovered, uri: photoUri(file) };
}
