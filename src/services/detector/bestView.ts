import type { CloverDetectionBox, DetectionTrack } from '../detectionTracker';
import type { FractionBox } from './tiles';

export const VIEW_DURATION_MS = 1000;
const GRID = 16;

// One short string instead of hundreds of separately marshalled worklet values.
export type LeafDetail = { patch: string; visibility: number };

/**
 * Sample the actual detector pixels before the resize plugin recycles them.
 * Brightness pattern identifies the plant. Edge contrast and the fourfold
 * component around its centre help rank views, never establish a find.
 */
export function inspectLeaves(rgb: Float32Array, size: number, box: CloverDetectionBox, rank = true): LeafDetail | null {
  'worklet';
  const side = Math.max(box.width, box.height);
  const left = box.x - side / 2;
  const top = box.y - side / 2;
  if (!(side >= 24 && left >= 1 && top >= 1 && left + side < size - 1 && top + side < size - 1)) return null;
  let patch = '';
  let sharp = 0;
  let broad = 0;
  let lit = 0;
  let green = 0;
  let count = 0;
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const px = Math.floor(left + (x + 0.5) * side / GRID);
      const py = Math.floor(top + (y + 0.5) * side / GRID);
      const i = (py * size + px) * 3;
      const g = rgb[i + 1];
      const luma = (rgb[i] + 2 * g + rgb[i + 2]) * 0.25;
      const neighbours = (rgb[i - 2] + rgb[i + 4] + rgb[i + 1 - size * 3] + rgb[i + 1 + size * 3]) / 4;
      patch += String.fromCharCode(32 + Math.round((luma + neighbours) * 127.5));
      // Ignore the corners, where surrounding grass can look sharper than the subject.
      if ((x - 7.5) ** 2 + (y - 7.5) ** 2 > 64) continue;
      count++;
      // Compare the same edges at two distances. Absolute contrast alone can
      // favour a blurry dark edge over a sharp leaf under even lighting.
      if (rank && px >= 3 && py >= 3 && px < size - 3 && py < size - 3) {
        const wide = (rgb[i - 8] + rgb[i + 10] + rgb[i + 1 - size * 9] + rgb[i + 1 + size * 9]) / 4;
        sharp += Math.min(0.12, Math.abs(g - neighbours));
        broad += Math.min(0.12, Math.abs(g - wide));
      }
      if (luma > 0.08 && luma < 0.94) lit++;
      if (g > rgb[i] && g > rgb[i + 2]) green++;
    }
  }
  if (lit < count * 0.65 || green < count * 0.25) return null;
  if (!rank) return { patch, visibility: 0 };

  // A four-lobed contour alternates between leaf and gap four times around
  // a ring. Take the magnitude so rotating the clover does not change its rank.
  let cosine = 0;
  let sine = 0;
  for (let k = 0; k < 24; k++) {
    const angle = k * Math.PI / 12;
    for (let radius = 4; radius <= 7; radius++) {
      const x = Math.round(7.5 + radius * Math.cos(angle));
      const y = Math.round(7.5 + radius * Math.sin(angle));
      const v = patch.charCodeAt(y * GRID + x) - 32;
      cosine += v * Math.cos(4 * angle);
      sine += v * Math.sin(4 * angle);
    }
  }
  const separation = Math.min(1, Math.hypot(cosine, sine) / (96 * 14));
  const focus = Math.min(1, sharp / (broad + count * 0.002) * 1.8);
  const visibility = 0.32 * separation + 0.43 * focus + 0.10 * lit / count + 0.15 * box.confidence;
  return { patch, visibility };
}

// Normalized correlation tolerates exposure changes and a small change in box centre.
function similarity(a: string, b: string) {
  let best = 0;
  const n = (GRID - 2) ** 2;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      let x = 0, y = 0, xx = 0, yy = 0, xy = 0;
      for (let row = 1; row < GRID - 1; row++) {
        for (let col = 1; col < GRID - 1; col++) {
          const i = row * GRID + col;
          const u = a.charCodeAt(i);
          const v = b.charCodeAt(i + dy * GRID + dx);
          x += u;
          y += v;
          xx += u * u;
          yy += v * v;
          xy += u * v;
        }
      }
      const va = xx - x * x / n;
      const vb = yy - y * y / n;
      if (Math.min(va, vb) > 25 * n) best = Math.max(best, (xy - x * y / n) / Math.sqrt(va * vb));
    }
  }
  return best;
}

export type SelectedView<T> = {
  image: T;
  rotation: 0 | 90 | 180 | 270;
  box: FractionBox;
  visibility: number;
  at: number;
};

export type ViewAnchor = {
  id: string;
  box: CloverDetectionBox;
  detail: LeafDetail;
  at: number;
  rotation: 0 | 90 | 180 | 270;
  width: number;
  height: number;
};

export type ViewFrame<T> = {
  id: number;
  at: number;
  rotation: ViewAnchor['rotation'];
  image: T;
  details: (LeafDetail | null)[];
};

/** The optional pass follows exactly one primary track and keeps only its best actual frame. */
export class ViewSequence<T> {
  readonly start: number;
  private anchor: ViewAnchor;
  private previous: { at: number; box: CloverDetectionBox; detail: LeafDetail };
  private selected?: SelectedView<T>;
  private count = 0;
  private stable = false;
  private stopped = false;

  constructor(start: number, anchor: ViewAnchor) {
    this.start = start;
    this.anchor = anchor;
    this.previous = anchor;
  }

  observe(
    frame: ViewFrame<T>,
    boxes: CloverDetectionBox[],
    ids: string[],
    tracks: DetectionTrack[],
    width: number,
    height: number,
  ) {
    const { at, rotation, details } = frame;
    const elapsed = at - this.start;
    if (this.stopped || frame.id !== this.start || elapsed < 0 || elapsed >= VIEW_DURATION_MS) return;
    if (at <= this.previous.at) return;
    // The first frame may follow a short pause for the high-resolution exposure.
    if (width !== this.anchor.width || height !== this.anchor.height || rotation !== this.anchor.rotation ||
        at - this.previous.at > (this.count === 0 ? 850 : 420) || (!this.count && elapsed > 420)) {
      this.stopped = true;
      return;
    }
    const index = ids.indexOf(this.anchor.id);
    const track = tracks.find((t) => t.id === this.anchor.id);
    const box = boxes[index];
    const detail = details[index];
    if (!track || !box || !detail || !Number.isFinite(detail.visibility)) return;

    const prior = this.previous.box;
    const scale = Math.max(prior.width, prior.height);
    const ratio = Math.max(box.width, box.height) / scale;
    const distance = Math.hypot(box.x - prior.x, box.y - prior.y);
    const ambiguous = boxes.some((b, i) => i !== index && Math.hypot(b.x - prior.x, b.y - prior.y) <= distance + scale * 0.14);
    if (ambiguous || distance > scale * 0.55 || ratio < 0.72 || ratio > 1.4 ||
        similarity(this.previous.detail.patch, detail.patch) < 0.48 || similarity(this.anchor.detail.patch, detail.patch) < 0.35) {
      this.stopped = true;
      return;
    }
    this.previous = { at, box, detail };
    this.count++;
    this.stable ||= track.isStable;
    if (box.confidence >= 0.35 && (!this.selected || detail.visibility > this.selected.visibility)) {
      this.selected = {
        image: frame.image, rotation, at, visibility: detail.visibility,
        box: { x: box.x / width, y: box.y / height, width: box.width / width, height: box.height / height },
      };
    }
  }

  finish() {
    if (this.stopped || !this.stable || this.count < 3 || this.previous.at - this.start < 600) return;
    return this.selected;
  }
}
