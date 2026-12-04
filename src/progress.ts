// Le checkpoint contient uniquement des lots d'extensions validés en base.
export function committedProgress(checkpoint: unknown): { sets: number; cards: number } {
  if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) return { sets: 0, cards: 0 };
  const totals = Object.values(checkpoint).filter((total): total is number => typeof total === 'number' && Number.isSafeInteger(total) && total >= 0);
  return { sets: totals.length, cards: totals.reduce((sum, total) => sum + total, 0) };
}
export function elapsedTime(start: unknown, end: unknown, now = Date.now()): string {
  if (typeof start !== 'string') return 'Non disponible';
  const from = Date.parse(start);
  const to = typeof end === 'string' ? Date.parse(end) : now;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 'Non disponible';
  const seconds = Math.floor((to - from) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [hours, minutes, seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

// Bilan de catalog-sync (v0.3.2+) : couverture des prix avant/après et diagnostics non bloquants.
export interface PriceCoverage { activeCards: number; pricedCards: number }
export interface SyncSummary {
  coverage?: { before: PriceCoverage; after: PriceCoverage };
  diagnostics: { code: string; label: string; count: number }[];
}
const diagnosticNames: Record<string, string> = {
  provider_total_exceeded: 'Extension avec plus de cartes que son total déclaré',
  missing_price_match: 'Carte sans prix, aucune source de secours ne la trouve',
  price_source_error: 'Erreur d’une source de prix de secours',
  price_source_paused: 'Source de prix de secours mise en pause',
};
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function coverageOf(value: unknown): PriceCoverage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { activeCards, pricedCards } = value as Record<string, unknown>;
  return count(activeCards) && count(pricedCards) && pricedCards <= activeCards ? { activeCards, pricedCards } : undefined;
}
// Rien n'est déduit : une couverture incomplète ou incohérente est omise, un code inconnu garde son nom brut.
export function syncSummary(counters: unknown): SyncSummary {
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) return { diagnostics: [] };
  const { priceCoverage, diagnostics } = counters as Record<string, unknown>;
  const raw = priceCoverage && typeof priceCoverage === 'object' ? priceCoverage as Record<string, unknown> : {};
  const before = coverageOf(raw.before);
  const after = coverageOf(raw.after);
  const totals = new Map<string, number>();
  for (const item of Array.isArray(diagnostics) ? diagnostics : []) {
    const code = item && typeof item === 'object' ? (item as Record<string, unknown>).code : undefined;
    if (typeof code === 'string' && code) totals.set(code, (totals.get(code) ?? 0) + 1);
  }
  return {
    ...(before && after ? { coverage: { before, after } } : {}),
    diagnostics: [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([code, n]) => ({ code, label: diagnosticNames[code] ?? code, count: n })),
  };
}
export function coverageText({ before, after }: { before: PriceCoverage; after: PriceCoverage }): string {
  const percent = (c: PriceCoverage) => c.activeCards ? `${Math.round(100 * c.pricedCards / c.activeCards)} %` : '—';
  const n = (value: number) => value.toLocaleString('fr-CA');
  return `Cartes avec un prix : ${n(before.pricedCards)} → ${n(after.pricedCards)} sur ${n(after.activeCards)} (${percent(before)} → ${percent(after)})`;
}
