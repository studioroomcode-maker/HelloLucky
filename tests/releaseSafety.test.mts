import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('quality check detects changed policy or model in an isolated copy', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'hl-gates-'));
  try {
    const check = () => spawnSync(process.execPath, ['scripts/check_release.mjs'], { cwd, encoding: 'utf8' });
    for (const folder of ['assets/model', 'scripts', 'src', 'docs']) mkdirSync(join(cwd, folder), { recursive: true });
    for (const file of [
      'assets/model/clover.tflite',
      'assets/model/clover_verifier.tflite',
      'src/privacyText.ts',
      'scripts/check_release.mjs',
      'scripts/make_privacy_html.mts',
      'docs/privacy-policy.html',
    ])
      copyFileSync(file, join(cwd, file));
    assert.equal(check().status, 0);
    appendFileSync(join(cwd, 'docs/privacy-policy.html'), 'outdated');
    assert.match(check().stderr, /Privacy HTML is stale/);
    appendFileSync(join(cwd, 'assets/model/clover_verifier.tflite'), 'wrong');
    assert.match(check().stderr, /Unapproved model/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
