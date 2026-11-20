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
  return hours ? `${hours} h ${minutes} min` : minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}
