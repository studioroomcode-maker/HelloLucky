import { badgeLook, type Glyph } from './badges';

/** Tile colours of the badge screen: background, text and glyph. */
export const TONES = {
  light: {
    green: { bg: '#BFE99F', ink: '#173F20', glyph: '#2F8A44' },
    blue: { bg: '#AEDDFB', ink: '#0F3A5C', glyph: '#2784C6' },
    yellow: { bg: '#FFE07A', ink: '#523700', glyph: '#D98A00' },
    pink: { bg: '#FFC6D3', ink: '#6E1B3A', glyph: '#D63D63' },
    locked: { bg: '#F0F3EE', ink: '#526056', glyph: '#7F8D81' },
  },
  dark: {
    green: { bg: '#24492E', ink: '#D3F2C4', glyph: '#72CF7E' },
    blue: { bg: '#1D3F5A', ink: '#CFE9FB', glyph: '#6DB9EE' },
    yellow: { bg: '#4D3D14', ink: '#FBE7AE', glyph: '#F0B83A' },
    pink: { bg: '#532738', ink: '#FFD5E0', glyph: '#F0819F' },
    locked: { bg: '#222E25', ink: '#A9B9AB', glyph: '#7F8D81' },
  },
};
export type Tone = keyof typeof TONES.light;

const TONE: Record<Glyph, Tone> = {
  clover: 'green', sprout: 'green', leaf: 'green', pencil: 'green', book: 'green', calendar: 'green', return: 'green',
  pin: 'blue', globe: 'blue', eye: 'blue', arrows: 'blue', snowflake: 'blue', clock: 'blue', house: 'blue',
  robot: 'yellow', crown: 'yellow', sparkle: 'yellow', trophy: 'yellow', sun: 'yellow', star: 'yellow', bolt: 'yellow',
  letter: 'pink', gift: 'pink', heart: 'pink', cake: 'pink', blossom: 'pink', flame: 'pink',
};
export const badgeTone = (id: string): Tone => TONE[badgeLook(id).glyph];

export type TileRow = { start: number; weights: number[] };
const THREES = [[1, 1, 1], [1, 1], [1, 1, 1], [2, 1], [1, 1, 1], [1, 1], [1, 1, 1], [1, 2]];
const PAIRS = [[1, 1], [1, 1], [1]];

/**
 * Rows of tiles by width weight, repeating to any length. `pairs` (long words, big text, narrow screens) never puts
 * three side by side. A short last row keeps its weights; the screen leaves the rest empty.
 */
export function tileRows(from: number, count: number, pairs: boolean): TileRow[] {
  const pattern = pairs ? PAIRS : THREES;
  const rows: TileRow[] = [];
  for (let start = from; start < count; start += pattern[(rows.length - 1) % pattern.length].length) {
    rows.push({ start, weights: pattern[rows.length % pattern.length] });
  }
  return rows;
}
