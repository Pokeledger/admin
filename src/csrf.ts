// Le nonce est lié au cookie courant, jamais à une copie potentiellement ancienne du HTML.
export async function getCsrfToken(): Promise<string> {
  const response = await fetch('/csrf', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Votre formulaire a expiré. Rechargez la page et réessayez.');
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || !('csrf' in data) || typeof data.csrf !== 'string' || !/^[a-f0-9]{64}$/.test(data.csrf)) throw new Error('La vérification de sécurité est indisponible. Réessayez.');
  return data.csrf;
}
