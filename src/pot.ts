/** Luck pot growth: the stage index and how many more finds reach the next one. */
export const POT_STAGES = [0, 1, 3, 6, 12, 20] as const;

export function potStage(finds: number) {
  let stage = 0;
  POT_STAGES.forEach((min, i) => {
    if (finds >= min) stage = i;
  });
  const next = POT_STAGES[stage + 1];
  return { stage, toNext: next === undefined ? 0 : next - finds };
}

/** The pot in the find screen's scene, in units of a 390-wide design: its size, how far it hangs off the side, and its
 * bottom on each side (the hill behind it is lower on the left). */
export const POT_SPOT = { size: 150, side: -7, right: 22.5, left: 16 } as const;
// Where the plant's top is in the drawing (src/ui/LuckPot.tsx), as a share of its size, for each stage.
const PLANT_TOP = [0.54, 0.36, 0.2, 0.1, 0.06, 0.06];

/** The side where the pot leaves the clover's frame (scene coordinates) visible: right, else left, else none. */
export function potSide(
  frame: { left: number; top: number; width: number; height: number } | undefined,
  scene: { width: number; height: number; k: number },
  stage: number,
): 'right' | 'left' | undefined {
  if (!frame) return 'right';
  const { size, side } = POT_SPOT;
  const pad = 0.1; // the corner marks sit a little outside the frame
  return (['right', 'left'] as const).find((at) => {
    const x = at === 'right' ? scene.width - (side + size) * scene.k : side * scene.k;
    const top = scene.height - (POT_SPOT[at] + size * (1 - PLANT_TOP[stage])) * scene.k;
    return (
      frame.top + frame.height * (1 + pad) <= top ||
      frame.left + frame.width * (1 + pad) <= x + size * 0.18 * scene.k ||
      frame.left - frame.width * pad >= x + size * 0.82 * scene.k
    );
  });
}
