import type { FractionBox } from './tiles';

/** Shared low-resolution, upright coordinate system for the two photos. */
export type GrayView = { width: number; height: number; pixels: Uint8Array };

export function grayView(raw: { width: number; height: number; pixelFormat: string; buffer: ArrayBuffer }): GrayView {
  const { width, height } = raw;
  const order = raw.pixelFormat.toUpperCase();
  const [r, g, b] = ['R', 'G', 'B'].map((channel) => order.indexOf(channel));
  const bytes = new Uint8Array(raw.buffer);
  const stride = bytes.length / height;
  if (![3, 4].includes(order.length) || Math.min(r, g, b) < 0 || !Number.isInteger(stride) || stride < width * order.length) {
    throw new Error('Unsupported alignment image');
  }
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = y * stride + x * order.length;
      pixels[y * width + x] = (bytes[src + r] + 2 * bytes[src + g] + bytes[src + b]) >> 2;
    }
  }
  return { width, height, pixels };
}

// Match the neighborhood as well as the clover. Normalize out changes in exposure.
// A single global camera shift would break when stems move independently in wind.
function displacement(from: GrayView, to: GrayView, x: number, y: number, radius: number, reach: number, scale = 1) {
  const { width, height } = from;
  if (x < radius || x >= width - radius || y < radius || y >= height - radius) return;
  const offsets: number[] = [];
  const patch: number[] = [];
  let sum = 0;
  let squared = 0;
  for (let dy = -radius; dy <= radius; dy += 2) {
    for (let dx = -radius; dx <= radius; dx += 2) {
      const offset = (y + dy) * width + x + dx;
      offsets.push((y + Math.round(dy * scale)) * width + x + Math.round(dx * scale));
      const value = from.pixels[offset];
      patch.push(value);
      sum += value;
      squared += value * value;
    }
  }
  const n = offsets.length;
  const energy = squared - sum * sum / n;
  if (energy < 64 * n) return; // Almost uniform or too blurred to align reliably.
  const side = 2 * reach + 1;
  const scores = new Float32Array(side * side);
  let best = 0;
  let bx = 0;
  let by = 0;
  const margin = Math.round(radius * scale);
  for (let dy = -reach; dy <= reach; dy++) {
    if (y + dy < margin || y + dy >= height - margin) continue;
    for (let dx = -reach; dx <= reach; dx++) {
      if (x + dx < margin || x + dx >= width - margin) continue;
      const shift = dy * width + dx;
      let total = 0;
      let sq = 0;
      let dot = 0;
      for (let i = 0; i < n; i++) {
        const v = to.pixels[offsets[i] + shift];
        total += v;
        sq += v * v;
        dot += v * patch[i];
      }
      const variance = sq - total * total / n;
      if (variance < 64 * n) continue;
      const score = (dot - sum * total / n) / Math.sqrt(energy * variance);
      scores[(dy + reach) * side + dx + reach] = score;
      if (score > best) {
        best = score;
        bx = dx;
        by = dy;
      }
    }
  }
  if (best < 0.75 || Math.max(Math.abs(bx), Math.abs(by)) >= reach) return;
  // Repeated textures in a clover patch can produce several distinct peaks.
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] >= best - 0.06 && Math.hypot(i % side - reach - bx, Math.floor(i / side) - reach - by) > 3) return;
  }
  return { dx: bx, dy: by, score: best };
}

/** Return a prediction in the second frame only after an unambiguous round trip. */
export function alignCandidate(a: GrayView, b: GrayView, box: FractionBox): FractionBox | undefined {
  if (a.width !== b.width || a.height !== b.height) return;
  const x = Math.round(box.x * a.width);
  const y = Math.round(box.y * a.height);
  const size = Math.max(box.width * a.width, box.height * a.height);
  if (size < 4 || ![x, y, size].every(Number.isFinite)) return;
  const radius = Math.max(10, Math.min(20, Math.round(size * 1.2)));
  const reach = Math.round(Math.min(a.width, a.height) * 0.12);
  const shift = displacement(a, b, x, y, radius, reach);
  if (!shift || Math.hypot(shift.dx, shift.dy) < 2) return;
  const back = displacement(b, a, x + shift.dx, y + shift.dy, radius, reach);
  if (!back || Math.hypot(back.dx + shift.dx, back.dy + shift.dy) > 1.5) return;
  return {
    x: box.x + shift.dx / a.width,
    y: box.y + shift.dy / a.height,
    width: box.width,
    height: box.height,
  };
}

/** Offline trial. Compare the existing translation check with small scale changes.
 * A stationary or ambiguous correspondence must not become a second vote. */
export function alignAtScales(a: GrayView, b: GrayView, box: FractionBox): FractionBox | undefined {
  if (a.width !== b.width || a.height !== b.height) return;
  const x = Math.round(box.x * a.width);
  const y = Math.round(box.y * a.height);
  const size = Math.max(box.width * a.width, box.height * a.height);
  if (size < 4 || ![x, y, size].every(Number.isFinite)) return;
  const reach = Math.round(Math.min(a.width, a.height) * 0.12);
  const radius = Math.max(10, Math.min(20, Math.round(size * 1.2)));
  const candidates = [1, 0.85, 1 / 0.85, 0.7, 1 / 0.7].flatMap((scale) => {
    const match = displacement(a, b, x, y, radius, reach, scale);
    return match ? [{ ...match, scale }] : [];
  }).sort((left, right) => right.score - left.score);
  const winner = candidates[0];
  if (!winner || Math.hypot(winner.dx, winner.dy) < 2) return;
  if (candidates.some((c) => c.score >= winner.score - .06 && Math.hypot(c.dx - winner.dx, c.dy - winner.dy) > 3)) return;
  const { dx, dy, scale } = winner;
  const back = displacement(b, a, x + dx, y + dy, Math.round(radius * scale), reach, 1 / scale);
  if (!back || Math.hypot(back.dx + dx, back.dy + dy) > 1.5) return;
  return { x: box.x + dx / a.width, y: box.y + dy / a.height, width: box.width * scale, height: box.height * scale };
}
