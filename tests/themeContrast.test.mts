import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modules } from './helpers/journalFs.mts';
function light(color: string) {
  const rgb = color
    .slice(1)
    .match(/../g)!
    .map((v) => parseInt(v, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
test('primary and secondary contrast on light, dark and system', () => {
  for (const theme of ['system', 'light', 'dark']) {
    for (const system of ['light', 'dark']) {
      const p = modules({
        'react-native': { useColorScheme: () => system },
        '@/src/i18n': { lang: 'ko' },
        '@/src/services/findsStore': { useSettings: () => ({ theme }) },
      })('constants/theme').usePalette();
      for (const fg of [p.onPrimary, p.surfaceAlt, p.surface, p.background]) {
        const [x, y] = [light(p.primary), light(fg)].sort((a, b) => b - a);
        assert.ok((x + 0.05) / (y + 0.05) >= 4.5);
      }
    }
  }
});
