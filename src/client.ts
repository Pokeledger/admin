import { getCsrfToken } from './csrf.ts';
import { committedProgress, elapsedTime } from './progress.ts';
declare global { interface Window { SwaggerUIBundle?: (options: Record<string, unknown>) => unknown } }
export {};
const docs = document.querySelector<HTMLElement>('#swagger-ui');
if (docs) {
  window.addEventListener('load', () => window.SwaggerUIBundle?.({
    url: `/openapi/${docs.dataset.service}.json`, dom_id: '#swagger-ui',
    deepLinking: false, validatorUrl: null, supportedSubmitMethods: [],
    persistAuthorization: false, displayRequestDuration: false,
  }));
}
async function api(path: string, body?: unknown): Promise<Record<string, unknown>> {
  let response: Response;
  const csrf = body ? await getCsrfToken() : undefined;
  try {
    response = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf! } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
  } catch { throw new Error('Connexion impossible. Vérifiez le réseau puis réessayez.'); }
  if (response.status === 401 || response.status === 403) { location.assign('/login'); throw new Error('Votre session est terminée.'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? `Erreur HTTP ${response.status}`);
  return result;
}
const syncForm = document.querySelector<HTMLFormElement>('#sync-form');
const trackForm = document.querySelector<HTMLFormElement>('#track-form');
// Rediriger aussi une page laissée ouverte quand la session est révoquée ou expirée.
const checkSession = () => { void api('/api/session').catch(() => {}); };
const sessionTimer = setInterval(checkSession, 30_000);
window.addEventListener('focus', checkSession);
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
const result = document.querySelector<HTMLElement>('#run-result');
function text(parent: HTMLElement, tag: string, value: unknown, className = '') {
  const element = document.createElement(tag); element.className = className; element.textContent = String(value); parent.append(element); return element;
}
const states: Record<string, string> = { queued: 'En attente', running: 'En cours', completed: 'Terminée', partial: 'Partiellement terminée', failed: 'Échec' };
const date = (value: unknown) => typeof value === 'string' ? new Date(value).toLocaleString('fr-CA') : 'Non disponible';
async function follow(runId: string, currentGeneration: number) {
  if (!result) return;
  try {
    const run = await api(`/api/sync/${encodeURIComponent(runId)}`);
    if (generation !== currentGeneration) return;
    result.replaceChildren();
    text(result, 'p', states[String(run.status)] ?? `État inconnu : ${String(run.status)}`, `run-status ${['completed', 'partial', 'failed'].includes(String(run.status)) ? String(run.status) : ''}`);
    text(result, 'h3', `Exécution ${runId}`);
    text(result, 'p', `Mode : ${run.mode === 'full' ? 'complète' : run.mode === 'incremental' ? 'incrémentale' : 'non disponible'}`, 'muted');
    const progress = committedProgress(run.checkpoint);
    const metrics = text(result, 'div', '', 'sync-metrics');
    for (const [label, value] of [
      ['Extensions validées', progress.sets.toLocaleString('fr-CA')],
      ['Cartes enregistrées', progress.cards.toLocaleString('fr-CA')],
      ['Temps écoulé', elapsedTime(run.started_at, run.finished_at)],
    ]) {
      const metric = text(metrics, 'div', '', 'sync-metric');
      text(metric, 'span', label);
      text(metric, 'strong', value);
    }
    if (['queued', 'running'].includes(String(run.status))) text(result, 'p', 'Les compteurs progressent après chaque extension terminée.', 'muted');
    const times = text(result, 'dl', '', 'run-times');
    for (const [label, value] of [['Créée', run.created_at], ['Démarrée', run.started_at], ['Terminée', run.finished_at]]) { text(times, 'dt', label); text(times, 'dd', date(value)); }
    if (['queued', 'running'].includes(String(run.status))) {
      text(result, 'p', 'Le bilan détaillé sera disponible à la fin de la synchronisation.', 'muted');
    } else { text(result, 'h3', 'Bilan'); text(result, 'pre', JSON.stringify(run.counters ?? {}, null, 2)); }
    if (run.error) { text(result, 'h3', 'Erreurs'); text(result, 'pre', JSON.stringify(run.error, null, 2), 'notice error'); }
    if (['queued', 'running'].includes(String(run.status))) {
      text(result, 'p', 'Actualisation automatique toutes les 3 secondes.', 'muted');
      timer = setTimeout(() => { void follow(runId, currentGeneration); }, 3000);
    }
  } catch (error) {
    if (generation !== currentGeneration) return;
    result.replaceChildren(); text(result, 'p', error instanceof Error ? error.message : 'Erreur inconnue', 'notice error');
    text(result, 'p', 'Le suivi est arrêté. Utilisez « Consulter » pour réessayer.', 'muted');
  }
}
function track(runId: string) {
  if (timer) clearTimeout(timer);
  generation++;
  result?.replaceChildren();
  if (result) text(result, 'p', 'Chargement de l’exécution…', 'muted');
  void follow(runId, generation);
}
syncForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = document.querySelector<HTMLButtonElement>('#start-sync')!;
  const message = document.querySelector<HTMLElement>('#sync-message')!;
  button.disabled = true; button.textContent = 'Envoi en cours…'; message.hidden = true;
  try {
    const response = await api('/api/sync', { mode: new FormData(syncForm).get('mode') });
    if (typeof response.runId !== 'string') throw new Error('Réponse invalide : aucun identifiant reçu.');
    document.querySelector<HTMLInputElement>('#run-id')!.value = response.runId;
    message.textContent = 'Demande acceptée. Consultez l’état de l’exécution ci-dessous.'; message.className = 'notice'; message.hidden = false;
    track(response.runId);
  } catch (error) { message.textContent = error instanceof Error ? error.message : 'Échec de la demande'; message.className = 'notice error'; message.hidden = false; }
  finally { button.disabled = false; button.textContent = 'Lancer la synchronisation'; }
});
trackForm?.addEventListener('submit', event => {
  event.preventDefault();
  const runId = String(new FormData(trackForm).get('runId') ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(runId)) { if (result) { result.replaceChildren(); text(result, 'p', 'Identifiant invalide.', 'notice error'); } return; }
  track(runId);
});
window.addEventListener('pagehide', () => { generation++; clearInterval(sessionTimer); if (timer) clearTimeout(timer); });

const logoutForm = document.querySelector<HTMLFormElement>('form[action="/logout"]');
logoutForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = logoutForm.querySelector<HTMLButtonElement>('button')!;
  button.disabled = true;
  let message = logoutForm.querySelector<HTMLElement>('[role="alert"]');
  if (!message) { message = document.createElement('p'); message.setAttribute('role', 'alert'); logoutForm.append(message); }
  message.textContent = '';
  try { await api('/logout', {}); location.assign('/login'); }
  catch (error) { message.textContent = error instanceof Error ? error.message : 'Déconnexion impossible. Réessayez.'; }
  finally { button.disabled = false; }
});
