import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareInputs } from './prepare-review.mjs';

const documents = 'Contrat français : Évoli, quantité ≥ 1.\n';
const file = name => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+new\n`;

test('large diffs keep every file exactly once, with complete reference documents', () => {
  const diff = ['one.kt', 'two.kt', 'three.kt'].map(file).join('');
  const inputs = prepareInputs(documents, diff, 240);
  assert.ok(inputs.length > 1);
  const prefix = documents + '\n=== DIFF ===\n';
  assert.equal(inputs.map(input => input.slice(prefix.length)).join(''), diff);
  for (const input of inputs) {
    assert.ok(input.startsWith(prefix));
    assert.ok(Buffer.byteLength(input) <= 240);
    assert.ok(input.slice(prefix.length).startsWith('diff --git '));
  }
});

test('a small diff needs only one call', () => {
  assert.equal(prepareInputs(documents, file('one.kt')).length, 1);
});

test('oversized documents or files fail explicitly without truncation', () => {
  assert.throws(() => prepareInputs(documents, file('one.kt'), 10), /documents de référence/);
  assert.throws(() => prepareInputs('', file('one.kt'), 40), /one.kt/);
  assert.throws(() => prepareInputs(documents, ''), /vide/);
});

test('budget uses UTF-8 bytes, including non-ASCII content', () => {
  const diff = file('carte.kt').replace('+new', `+${'é'.repeat(30)}`);
  const exact = Buffer.byteLength(documents + '\n=== DIFF ===\n' + diff);
  assert.equal(prepareInputs(documents, diff, exact).length, 1);
  assert.throws(() => prepareInputs(documents, diff, exact - 1), /dépasse le budget/);
});
