// `printedTotal` : total imprimé de l'extension, `null` tant que Core n'a pas de source fiable (P2A26E1-208).
export interface CatalogSet { id: string; name: string; printedTotal: number | null; releaseDate: string | null; supported: boolean }
export interface CatalogCard {
  id: string; name: string; setId: string; setName: string; number: string;
  printedTotal: number | null; rarity: string | null; supertype: string | null;
  types: string[]; nationalPokedexNumbers: number[]; imageSmall: string | null;
  evolvesFrom: string | null; availableFinishes: string[]; isLocal: boolean; isSecret: boolean | null;
}
export interface CatalogPage { items: CatalogCard[]; page: number; pageSize: number; total: number }
export function validSetId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim() && value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f]/.test(value);
}
export function validatedSets(checkpoint: unknown, sets: CatalogSet[], query = ''): (CatalogSet & { committedCards: number; metadataAvailable: boolean })[] {
  if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) return [];
  const index = new Map(sets.map(set => [set.id, set]));
  const term = query.trim().toLocaleLowerCase('fr');
  return Object.entries(checkpoint).filter(([id, count]) => validSetId(id) && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
    .map(([id, count]) => {
      const metadata = index.get(id);
      // Sans métadonnées, le total imprimé reste inconnu : le nombre de cartes enregistrées n'en est pas un.
      return { ...(metadata ?? { id, name: id, printedTotal: null, releaseDate: null, supported: true }), committedCards: count as number, metadataAvailable: Boolean(metadata) };
    })
    .filter(set => !term || `${set.id} ${set.name}`.toLocaleLowerCase('fr').includes(term))
    .sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '') || a.name.localeCompare(b.name, 'fr') || a.id.localeCompare(b.id));
}
/** La ligne sous le nom d'une extension ouverte ; un total imprimé absent est dit, jamais remplacé par un autre nombre. */
export function setDialogMeta(set: Pick<CatalogSet, 'id' | 'printedTotal'>, releaseDate: string): string {
  const total = typeof set.printedTotal === 'number' && Number.isSafeInteger(set.printedTotal) && set.printedTotal >= 0
    ? `${set.printedTotal.toLocaleString('fr-CA')} cartes annoncées`
    : 'total imprimé non fourni';
  return `${set.id} · ${total} · ${releaseDate}`;
}
export function artworkUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'cdn.cardex-api.dev' && !url.username && !url.password && !url.port ? url.href : null;
  } catch { return null; }
}
