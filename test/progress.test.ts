import { test } from 'node:test';
import assert from 'node:assert/strict';
import { committedProgress, coverageText, elapsedTime, syncSummary } from '../src/progress.ts';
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
test('the sync report shows price coverage and counts diagnostics by code', () => {
  const summary = syncSummary({
    priceCoverage: { before: { activeCards: 21421, pricedCards: 13933 }, after: { activeCards: 21421, pricedCards: 18000 } },
    diagnostics: [
      { setId: 'xy7', code: 'provider_total_exceeded' }, { cardId: 'a', code: 'missing_price_match' },
      { cardId: 'b', code: 'missing_price_match' }, { cardId: 'c', code: 'new_code' },
    ],
  });
  assert.deepEqual(summary.coverage, { before: { activeCards: 21421, pricedCards: 13933 }, after: { activeCards: 21421, pricedCards: 18000 } });
  assert.deepEqual(summary.diagnostics.map(d => [d.code, d.count]), [['missing_price_match', 2], ['new_code', 1], ['provider_total_exceeded', 1]]);
  assert.equal(summary.diagnostics[1].label, 'new_code');
  assert.match(coverageText(summary.coverage!), /13\u00a0933 → 18\u00a0000 sur 21\u00a0421 \(65 % → 84 %\)|13.933 → 18.000 sur 21.421 \(65 % → 84 %\)/);
});
test('the sync report invents nothing from missing or inconsistent counters', () => {
  for (const value of [null, undefined, [], 'x', {}]) assert.deepEqual(syncSummary(value), { diagnostics: [] });
  assert.equal(syncSummary({ priceCoverage: { before: { activeCards: 10, pricedCards: 11 }, after: { activeCards: 10, pricedCards: 5 } } }).coverage, undefined);
  assert.equal(syncSummary({ priceCoverage: { after: { activeCards: 10, pricedCards: 5 } } }).coverage, undefined);
  assert.deepEqual(syncSummary({ diagnostics: [null, {}, { code: '' }, 'x'] }).diagnostics, []);
});
