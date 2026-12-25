import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import ts from 'typescript';

const before = execFileSync('git', ['show', '0fb619f:src/badges.ts'], { encoding: 'utf8' });
const after = readFileSync('src/badges.ts', 'utf8');
const implementations = [before, after].map((code) => {
  const exports: any = {};
  new Function(
    'exports',
    ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  )(exports);
  return exports.earnedBadges;
});

for (const size of [100, 1000, 5000]) {
  const data = Array.from({ length: size }, (_, i) => ({
    createdAt: new Date(Date.UTC(2025, 0, 1) + i * 6000000).toISOString(),
    aiDetected: i % 2 === 0,
    note: '',
    latitude: 36 + (i % 65) * 0.00032,
    longitude: 127 + (i % 29) * 0.00055,
  }));
  const elapsed = [[], []] as number[][];
  let first: string[] | undefined;
  for (let round = 0; round < 4; round++)
    for (const i of round % 2 ? [1, 0] : [0, 1]) {
      const t = performance.now();
      const badges = [...implementations[i](data, { sentLuck: 0, receivedLuck: 0, fortunes: 50 })].sort();
      if (round) elapsed[i].push(performance.now() - t);
      first ??= badges;
      assert.deepEqual(badges, first);
    }
  const [beforeMs, afterMs] = elapsed.map((a) => a.sort((a, b) => a - b)[1]);
  console.log(JSON.stringify({ size, beforeMs, afterMs, badges: first!.length, equal: true }));
}
