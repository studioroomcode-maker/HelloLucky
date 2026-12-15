/**
 * Input centers and sizes in pixels of the upright photo. The weak responses
 * below are hints for spending a zoom pass. A hint is never a detection.
 */
export type Response = {
  x: number; y: number; width: number; height: number; four: number; three: number;
};
export type FocusWindow = { left: number; top: number; side: number };

export function readFocusResponses(output: Float32Array, view: FocusWindow) {
  const count = output.length / 6;
  if (!Number.isInteger(count)) throw new Error('Expected six YOLO channels');
  const results: Response[] = [];
  for (let i = 0; i < count; i++) {
    const four = output[4 * count + i], three = output[5 * count + i];
    // For the 10:1 check, any three score above .01 can veto a .10 four.
    if (four < .001 && three < .01) continue;
    results.push({
      x: view.left + output[i] * view.side, y: view.top + output[count + i] * view.side,
      width: output[2 * count + i] * view.side, height: output[3 * count + i] * view.side,
      four, three,
    });
  }
  return results;
}

function valid(r: Response, width: number, height: number) {
  return r.x >= 0 && r.x < width && r.y >= 0 && r.y < height && r.width > 0 && r.height > 0
    && r.four >= 0 && r.four <= 1 && r.three >= 0 && r.three <= 1;
}

function near(a: Response, b: Response) {
  const radius = .35 * Math.max(a.width, a.height, b.width, b.height);
  return Math.abs(a.x-b.x) <= radius && Math.abs(a.y-b.y) <= radius;
}

function around(seed: Response, side: number, width: number, height: number) {
  const start = (p: number, limit: number) => Math.max(0, Math.min(limit - side, Math.round(p - side / 2)));
  return { left: start(seed.x, width), top: start(seed.y, height), side };
}

/** Two crops at most. Avoid spending the budget on multiple anchors from one leaf. */
export function planFocus(responses: Response[], width: number, height: number) {
  const short = Math.min(width, height);
  if (!Number.isInteger(short) || short < 64) return [];
  const seeds: (Response & { weight: number })[] = [];
  const small = responses.filter((r) => valid(r, width, height) && r.four >= .003 && r.four >= r.three
    && Math.max(r.width, r.height) <= .105 * short && Math.min(r.width, r.height) >= .01 * short)
    .sort((a, b) => b.four - a.four);
  for (const r of small) {
    if (seeds.some((s) => near(s, r))) continue;
    // Unresolved peaks have priority. Strong detections still point to clusters.
    const weight = r.four >= .35 ? .18 : Math.sqrt(r.four);
    seeds.push({ ...r, weight });
    if (seeds.length >= 48) break;
  }
  const windows: FocusWindow[] = [];
  let todo = seeds;
  while (windows.length < 2 && todo.length) {
    let best = 0;
    let winner: FocusWindow | undefined;
    for (const seed of todo) {
      const side = Math.round(Math.max(.25 * short, Math.min(.55 * short, 7 * Math.max(seed.width, seed.height))));
      const view = around(seed, side, width, height);
      let score = 0;
      for (const r of todo) {
        const edge = Math.min(r.x - view.left, r.y - view.top, view.left + side - r.x, view.top + side - r.y);
        if (edge < .6 * Math.max(r.width, r.height)) continue;
        const size = Math.max(r.width, r.height) / side;
        // Reward a whole cluster at a usable scale, not the largest crop.
        score += r.weight * Math.min(1, size / .12, .24 / size) * Math.min(1, 4 * edge / side);
      }
      if (score > best) {
        best = score;
        winner = view;
      }
    }
    if (!winner) break;
    const { left, top, side } = winner;
    windows.push(winner);
    todo = todo.filter((r) => Math.min(r.x - left, r.y - top, left + side - r.x, top + side - r.y)
      < .6 * Math.max(r.width, r.height));
  }
  return windows;
}
