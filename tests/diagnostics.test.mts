import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diagnose, diagnosticReport, watchFatal } from '../src/services/diagnostics.ts';
test('bounded local diagnostics, global recovery subscription, no error payload', () => {
  let failures = 0;
  const off = watchFatal(() => failures++);
  for (let i = 0; i < 50; i++) diagnose('runtime', 'unexpected', i);
  off();
  diagnose('runtime', 'unexpected');
  assert.equal(failures, 50);
  const { entries } = JSON.parse(diagnosticReport('1.0.11'));
  assert.equal(entries.length, 32);
  assert.deepEqual(Object.keys(entries[0]), ['operation', 'failure', 'elapsedMs']);
});
