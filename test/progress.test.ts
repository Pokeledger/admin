import { test } from 'node:test';
import assert from 'node:assert/strict';
import { committedProgress, elapsedTime } from '../src/progress.ts';
test('live progress counts only committed extension checkpoints', () => {
  assert.deepEqual(committedProgress({ base1: 102, base2: 64, empty: 0 }), { sets: 3, cards: 166 });
});
test('live progress does not invent counts from malformed or absent data', () => {
  for (const value of [null, undefined, [], 'unknown']) assert.deepEqual(committedProgress(value), { sets: 0, cards: 0 });
  assert.deepEqual(committedProgress({ valid: 5, negative: -1, text: '20', missing: null, fraction: 1.5 }), { sets: 1, cards: 5 });
});
test('elapsed time uses the actual start and freezes when finished', () => {
  assert.equal(elapsedTime('2026-11-20T16:52:36Z', null, Date.parse('2026-11-20T17:53:40Z')), '01:01:04');
  assert.equal(elapsedTime('2026-11-20T16:52:36Z', '2026-11-20T16:54:40Z'), '00:02:04');
  assert.equal(elapsedTime('2026-11-20T16:52:36Z', null, Date.parse('2026-11-20T16:52:42Z')), '00:00:06');
});
test('missing, invalid or inconsistent dates remain explicitly unavailable', () => {
  assert.equal(elapsedTime(null, null), 'Non disponible');
  assert.equal(elapsedTime('invalid', null), 'Non disponible');
  assert.equal(elapsedTime('2026-11-20T17:00:00Z', '2026-11-20T16:00:00Z'), 'Non disponible');
});
