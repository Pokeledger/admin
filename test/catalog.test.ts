import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artworkUrl, setDialogMeta, validatedSets, validSetId } from '../src/catalog.ts';
import type { CatalogSet } from '../src/catalog.ts';
const sets: CatalogSet[] = [
  { id: 'base1', name: 'Base', printedTotal: 102, releaseDate: '1999-01-09', supported: true },
  { id: 'xy6', name: 'Roaring Skies', printedTotal: 112, releaseDate: '2015-05-06', supported: true },
  { id: 'unfinished', name: 'Not validated', printedTotal: 200, releaseDate: '2026-11-20', supported: true },
];
test('explorer only shows extensions committed in the selected execution', () => {
  const result = validatedSets({ base1: 102, xy6: 112 }, sets);
  assert.deepEqual(result.map(set => set.id), ['xy6', 'base1']); assert.equal(result[0].committedCards, 112);
  assert.ok(!result.some(set => set.id === 'unfinished'));
});
test('extension search uses actual names and identifiers', () => {
  assert.deepEqual(validatedSets({ base1: 102, xy6: 112 }, sets, 'ROARING').map(set => set.id), ['xy6']);
  assert.deepEqual(validatedSets({ base1: 102 }, sets, 'base1').map(set => set.committedCards), [102]);
  assert.equal(validatedSets({ base1: 102 }, sets, 'unknown').length, 0);
});
test('missing metadata stays explicit and malformed checkpoints are rejected', () => {
  assert.deepEqual(validatedSets(null, sets), []);
  const unknown = validatedSets({ unknown: 8 }, sets)[0]; assert.equal(unknown.name, 'unknown'); assert.equal(unknown.metadataAvailable, false); assert.equal(unknown.releaseDate, null);
  assert.equal(unknown.printedTotal, null); assert.equal(unknown.committedCards, 8);
  assert.equal(validatedSets({ '.': 1, '..': 2, bad: -1, fraction: 1.5, text: '9' }, sets).length, 0);
});
test('artwork uses only the HTTPS CDN supplied by Core without credentials', () => {
  assert.equal(artworkUrl('https://cdn.cardex-api.dev/images/base1/card.png'), 'https://cdn.cardex-api.dev/images/base1/card.png');
  for (const url of ['http://cdn.cardex-api.dev/a', 'https://evil.example/a', 'https://cdn.cardex-api.dev.evil.example/a', 'https://secret@cdn.cardex-api.dev/a', 'javascript:alert(1)', 'https://cdn.cardex-api.dev:444/a', null]) assert.equal(artworkUrl(url), null);
});
test('set identifiers reject empty values, control characters and traversal markers', () => {
  for (const value of ['', '..', '.', ' base1', 'base1\n', null]) assert.equal(validSetId(value), false);
  assert.equal(validSetId('base1'), true);
});
test('an extension without printed total opens with an explicit mention (Core P2A26E1-208)', () => {
  const withoutTotal: CatalogSet = { id: 'sv3pt5', name: '151', printedTotal: null, releaseDate: '2023-09-22', supported: true };
  assert.equal(setDialogMeta(withoutTotal, 'sept. 2023'), 'sv3pt5 · total imprimé non fourni · sept. 2023');
  const opened = validatedSets({ sv3pt5: 207 }, [withoutTotal])[0];
  assert.equal(setDialogMeta(opened, 'sept. 2023'), 'sv3pt5 · total imprimé non fourni · sept. 2023');
  assert.equal(setDialogMeta({ id: 'base1', printedTotal: 102 }, 'janv. 1999'), 'base1 · 102 cartes annoncées · janv. 1999');
});
