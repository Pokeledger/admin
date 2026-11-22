import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// A byte budget for the complete input, including the repeated reference documents.
// This is deliberately conservative; it is not a token-count estimate.
export const MAX_INPUT_BYTES = 180_000;
const MARKER = '\n=== DIFF ===\n';

export function prepareInputs(documents, diff, maxBytes = MAX_INPUT_BYTES) {
  const prefix = documents + MARKER;
  const budget = maxBytes - Buffer.byteLength(prefix);
  if (budget <= 0) {
    throw new Error('Les documents de référence dépassent le budget de revue; aucun contenu tronqué.');
  }
  const files = diff.split(/(?=^diff --git )/m).filter(part => part.trim());
  const inputs = [];
  let current = '';
  for (const file of files) {
    if (Buffer.byteLength(file) > budget) {
      const name = file.split('\n', 1)[0];
      throw new Error(`Un fichier dépasse le budget de revue : ${name}. Aucun contenu tronqué.`);
    }
    if (Buffer.byteLength(current + file) > budget) {
      inputs.push(prefix + current);
      current = '';
    }
    current += file;
  }
  if (current) inputs.push(prefix + current);
  if (!inputs.length) throw new Error('Le diff à examiner est vide.');
  return inputs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [documentsPath, diffPath, outputDirectory] = process.argv.slice(2);
  if (!documentsPath || !diffPath || !outputDirectory) {
    throw new Error('Usage: node scripts/prepare-review.mjs <documents> <diff> <output-directory>');
  }
  const inputs = prepareInputs(readFileSync(documentsPath, 'utf8'), readFileSync(diffPath, 'utf8'));
  // The caller supplies a fresh directory: old parts must never be reviewed as part of a new diff.
  mkdirSync(outputDirectory);
  inputs.forEach((input, index) => {
    const name = `part-${String(index + 1).padStart(4, '0')}.txt`;
    writeFileSync(resolve(outputDirectory, name), input);
  });
  console.log(`Revue répartie en ${inputs.length} parties, ${MAX_INPUT_BYTES} octets maximum par entrée.`);
}
