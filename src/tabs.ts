/** Tab bar moves on the plain Stack (app/_layout.tsx): home stays at the bottom and at most one tab sits on it. */
export type Tab = 'index' | 'map' | 'letters' | 'badges';

export function tabMove(from: Tab, to: Tab): 'stay' | 'home' | 'push' | 'replace' {
  if (from === to) return 'stay';
  if (to === 'index') return 'home';
  return from === 'index' ? 'push' : 'replace';
}

/** A tab opened from anywhere but home (settings, a find) keeps its back button; on home the bar is the way back. */
export const tabNeedsBack = (routes: string[], at: number) => at > 0 && routes[at - 1] !== 'index';
