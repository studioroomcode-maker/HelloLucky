// One heart leaflet, same curve as the app icon (scripts/make_icons.py), tip at the origin, lobes up, ~0.85 tall.
export const LEAF =
  'M0 -.647L.004 -.672L.032 -.736L.096 -.806L.193 -.848L.306 -.838L.405 -.776L.463 -.675L.463 -.559L.405 -.444L.306 -.338L.193 -.241L.096 -.151L.032 -.074L0 0L-.032 -.074L-.096 -.151L-.193 -.241L-.306 -.338L-.405 -.444L-.463 -.559L-.463 -.675L-.405 -.776L-.306 -.838L-.193 -.848L-.096 -.806L-.032 -.736L-.004 -.672Z';

type Point = [number, number];
const points = LEAF.slice(1, -1).split('L').map((p) => p.split(' ').map(Number) as Point);
const tip = points.findIndex(([x, y]) => !x && !y);
/** Catmull-Rom curve through the same points. */
const curve = (p: Point[]) =>
  p.slice(0, -1).map(([x, y], i) => {
    const before = p[i - 1] ?? p[i];
    const to = p[i + 1];
    const after = p[i + 2] ?? to;
    const at = [x + (to[0] - before[0]) / 6, y + (to[1] - before[1]) / 6, to[0] - (after[0] - x) / 6, to[1] - (after[1] - y) / 6, ...to];
    return `C${at.map((v) => v.toFixed(4)).join(' ')}`;
  }).join('');
/** The same outline without LEAF's corners, which show once a leaf is drawn big. */
export const LEAF_SMOOTH = `M${points[0].join(' ')}${curve(points.slice(0, tip + 1))}${curve([...points.slice(tip), points[0]])}Z`;
