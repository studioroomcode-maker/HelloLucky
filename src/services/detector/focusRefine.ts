import type { FocusWindow, Response } from './focus';

/**
 * Choose up to two overlapping tiles of the center crop. Keep the 1.5x
 * context of the original scan so a 640px photo is not magnified to 6x.
 * Weak peaks only decide where to spend extra work.
 */
export function chooseFocusTiles(hints: Response[], frame: FocusWindow): FocusWindow[] {
  const { left, top, side } = frame;
  if (!Number.isInteger(side) || side < 64) return [];
  const size = Math.round(side * 2 / 3);
  const right = left + side - size, bottom = top + side - size;
  const options = [[left, top], [right, bottom], [right, top], [left, bottom]]
    .map(([x,y]) => ({ left: x, top: y, side: size }));
  const peaks: Response[] = [];
  const possible = hints.filter(r => r.four >= .003 && r.four <= 1 && r.three >= 0 && r.four >= r.three
    && Math.min(r.width, r.height) >= .01 * side && Math.max(r.width, r.height) <= .105 * side
    && r.x >= left && r.x < left + side && r.y >= top && r.y < top + side);
  for (const r of possible.sort((a,b) => b.four - a.four)) {
    if (!peaks.some(p => Math.max(Math.abs(p.x-r.x), Math.abs(p.y-r.y)) <= .35 *
        Math.max(r.width, r.height, p.width, p.height))) peaks.push(r);
    if (peaks.length === 48) break;
  }
  const plan: FocusWindow[] = [];
  const coverage = peaks.map(() => 0);
  while (plan.length < 2) {
    let best = 0;
    let winner: FocusWindow | undefined;
    let support: number[] = [];
    for (const view of options) {
      if (plan.includes(view)) continue;
      const values = peaks.map(r => {
        const x = r.x - view.left, y = r.y - view.top;
        const edge = Math.min(x, size-x, y, size-y);
        const diameter = Math.max(r.width, r.height);
        return edge < .6 * diameter ? 0 : Math.min(1, edge / (2 * diameter));
      });
      const score = values.reduce((sum, value, i) => {
        const f = peaks[i].four;
        // Prefer areas the first view missed, with a smaller vote for an
        // independent crop boundary around a dense group.
        return sum + value * (1 - .8 * coverage[i]) * (f >= .35 ? .12 : Math.sqrt(f));
      }, 0);
      if (score > best) {
        best = score;
        winner = view;
        support = values;
      }
    }
    if (!winner) break;
    plan.push(winner);
    support.forEach((v,i) => { coverage[i] = Math.max(coverage[i],v); });
  }
  return plan;
}

/** Score only the same neighborhood and size. Other leaves cannot vote. */
export function supportsFocus(candidate: Omit<Response, 'three'>, hints: Response[], side: number) {
  const span = Math.max(candidate.width, candidate.height);
  if (!(candidate.four >= .35 && candidate.four <= 1 && span <= .08 * side
    && Math.min(candidate.width, candidate.height) > 0)) return false;
  let four = 0, three = 0;
  for (const r of hints) {
    const scale = Math.max(r.width, r.height) / span;
    if (!(scale >= .55 && scale <= 1.8) ||
      !(Math.max(Math.abs(r.x-candidate.x), Math.abs(r.y-candidate.y)) <= .35 * span)) continue;
    if (!(r.four >= 0 && r.four <= 1 && r.three >= 0 && r.three <= 1)) return false;
    four = Math.max(four, r.four);
    three = Math.max(three, r.three);
  }
  // Diagnostic threshold. An ambiguous three/four response must not be
  // promoted just because the larger crop scored highly.
  return four >= .10 && four >= 10 * three;
}
