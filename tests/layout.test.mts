import { test } from 'node:test';
import assert from 'node:assert/strict';

import { modules } from './helpers/journalFs.mts';
import { tabMove, tabNeedsBack } from '../src/tabs.ts';
import { findOfToday } from '../src/warm.ts';

const { TONES, badgeTone, tileRows } = modules({})('src/badgeTiles') as typeof import('../src/badgeTiles');
const { BADGES } = modules({})('src/badges') as typeof import('../src/badges');
const { SCENES } = modules({
  'react-native': { useColorScheme: () => 'light' },
  '@/src/i18n': { lang: 'ko' },
  '@/src/services/findsStore': { useSettings: () => ({}) },
})('constants/theme') as typeof import('../constants/theme');

test('the pot only calls a fortune today\'s when the newest find is from today', () => {
  const at = (...date: [number, number, number, number, number]) => ({ createdAt: new Date(...date).toISOString() });
  const now = new Date(2026, 11, 25, 0, 5);
  const today = at(2026, 11, 25, 0, 1);
  const yesterday = at(2026, 11, 24, 23, 59);
  assert.equal(findOfToday([today, yesterday], now), today);
  assert.equal(findOfToday([yesterday], now), undefined);
  assert.equal(findOfToday([at(2025, 11, 25, 0, 1)], now), undefined, 'same day last year');
  assert.equal(findOfToday([], now), undefined);
});

test('badge rows show every badge once, in order, for any count', () => {
  for (const pairs of [false, true]) {
    for (const count of [0, 1, 2, 3, 9, 10, 499, 500]) {
      const from = pairs ? 0 : 1;
      const shown = tileRows(from, count, pairs).flatMap(({ start, weights }) => weights.map((_, i) => start + i).filter((i) => i < count));
      assert.deepEqual(shown, Array.from({ length: Math.max(count - from, 0) }, (_, i) => i + from), `${pairs} ${count}`);
    }
  }
  assert.ok(tileRows(0, 500, true).every(({ weights }) => weights.length <= 2), 'long words never get three in a row');
  const threes = tileRows(1, 500, false);
  assert.deepEqual(threes[8].weights, threes[0].weights, 'the pattern repeats');
});

test('tabs: home stays at the bottom and at most one tab sits on it', () => {
  assert.equal(tabMove('index', 'map'), 'push');
  assert.equal(tabMove('map', 'badges'), 'replace');
  assert.equal(tabMove('letters', 'index'), 'home');
  assert.equal(tabMove('badges', 'badges'), 'stay');
  assert.equal(tabNeedsBack(['index', 'map'], 1), false);
  assert.equal(tabNeedsBack(['index', 'settings', 'map'], 2), true);
  assert.equal(tabNeedsBack(['map'], 0), false);
});

function contrast(a: string, b: string) {
  const [x, y] = [a, b]
    .map((color) => color.slice(1).match(/../g)!.map((v) => parseInt(v, 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)))
    .map((rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2])
    .sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test('text on the hills, the tab bar and the badge tiles is readable in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    const s = SCENES[theme];
    const text = theme === 'light' ? '#16211A' : '#E8F1E8';
    for (const [name, a, b] of [['ground', '#FFFFFF', s.ground], ['bubble', text, s.bubble], ['icon', s.icon, s.sky], ['tab on', s.tabOn, s.bar], ['tab off', s.tabOff, s.bar]])
      assert.ok(contrast(a, b) >= 4.5, `${theme} ${name} ${contrast(a, b)}`);
    for (const [name, tone] of Object.entries(TONES[theme])) assert.ok(contrast(tone.ink, tone.bg) >= 4.5, `${theme} ${name}`);
  }
  for (const { id } of BADGES) assert.ok(badgeTone(id), id);
});
