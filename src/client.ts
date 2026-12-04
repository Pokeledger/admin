import { getCsrfToken } from './csrf.ts';
import { committedProgress, coverageText, elapsedTime, syncSummary } from './progress.ts';
import { createExplorer } from './explorer.ts';
declare global { interface Window { SwaggerUIBundle?: (options: Record<string, unknown>) => unknown } }
export {};
const docs = document.querySelector<HTMLElement>('#swagger-ui');
if (docs) window.addEventListener('load', () => window.SwaggerUIBundle?.({ url: `/openapi/${docs.dataset.service}.json`, dom_id: '#swagger-ui', deepLinking: false, validatorUrl: null, supportedSubmitMethods: [], persistAuthorization: false }));
class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
async function api(path: string, body?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const csrf = body ? await getCsrfToken() : undefined;
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(15_000);
    response = await fetch(path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf! } : {},
      body: body ? JSON.stringify(body) : undefined, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Connexion impossible. Vérifiez le réseau puis réessayez.');
  }
  if (response.status === 401 || response.status === 403) { location.assign('/login'); throw new Error('Votre session est terminée.'); }
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.message ?? `Erreur HTTP ${response.status}`);
  return result;
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-close-dialog]')) button.addEventListener('click', () => button.closest('dialog')?.close());
for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog')) dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});
const syncForm = document.querySelector<HTMLFormElement>('#sync-form');
const trackForm = document.querySelector<HTMLFormElement>('#track-form');
const explorer = document.querySelector('#sets-gallery') ? createExplorer(api) : null;
const syncDialog = document.querySelector<HTMLDialogElement>('#sync-dialog');
const openSync = document.querySelector<HTMLButtonElement>('#open-sync');
openSync?.addEventListener('click', () => syncDialog?.showModal());
let activeRun: Record<string, unknown> | undefined;
let trackedId = '';
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
let requestController: AbortController | undefined;
let disposed = false;
let pollInFlight = false;
const setText = (selector: string, value: string) => { const node = document.querySelector(selector); if (node && node.textContent !== value) node.textContent = value; };
const statusNames: Record<string, string> = { queued: 'En attente', running: 'Synchronisation en cours', completed: 'Synchronisation terminée', partial: 'Terminée avec des erreurs', failed: 'Synchronisation échouée' };
const validRunId = (value: string) => /^[a-zA-Z0-9_-]{1,200}$/.test(value);
const formatDate = (value: unknown) => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Non disponible';
  const date = new Date(value);
  return `${date.toLocaleDateString('fr-CA', { day: 'numeric', month: 'short' })} ${date.toLocaleTimeString('fr-FR', { hour12: false })}`;
};
function updateClock() {
  if (!activeRun) return;
  setText('#metric-clock', elapsedTime(activeRun.started_at, activeRun.finished_at));
}
function updateRun(run: Record<string, unknown>) {
  activeRun = run;
  const status = String(run.status);
  const live = status === 'queued' || status === 'running';
  const progress = committedProgress(run.checkpoint);
  setText('#metric-sets', progress.sets.toLocaleString('fr-CA'));
  setText('#metric-cards', progress.cards.toLocaleString('fr-CA'));
  updateClock();
  setText('#clock-caption', live ? 'Le temps s’actualise chaque seconde' : 'Durée de cette exécution');
  const badge = document.querySelector<HTMLElement>('#run-status')!;
  const label = statusNames[status] ?? `État inconnu : ${status}`;
  if (badge.dataset.status !== status) {
    badge.dataset.status = status;
    badge.className = `live-label ${live ? 'is-active' : status === 'completed' ? 'is-complete' : 'is-error'}`;
    const dot = document.createElement('span'); dot.className = 'status-dot';
    badge.replaceChildren(dot, document.createTextNode(label));
  }
  setText('#run-description', run.mode === 'full' ? 'Chaque extension est vérifiée et enregistrée au fil de l’import complet.' : 'Le catalogue se met à jour avec les extensions nouvelles ou modifiées.');
  const copy = document.querySelector<HTMLButtonElement>('#copy-run')!;
  copy.disabled = false; copy.title = `Copier ${trackedId}`; copy.textContent = `${trackedId.slice(0, 8)}…${trackedId.slice(-8)}`;
  setText('#created-at', formatDate(run.created_at)); setText('#started-at', formatDate(run.started_at)); setText('#finished-at', formatDate(run.finished_at));
  const indicator = document.querySelector('#live-indicator')!;
  const indicatorDot = document.createElement('span'); indicatorDot.className = 'status-dot';
  indicator.replaceChildren(indicatorDot, document.createTextNode(live ? 'Suivi en direct · chaque seconde' : 'Suivi terminé'));
  setText('#last-updated', `Actualisé à ${new Date().toLocaleTimeString('fr-CA', { hour12: false })}`);
  if (openSync) { openSync.disabled = live; openSync.innerHTML = live ? 'Synchronisation en cours' : 'Nouvelle synchronisation'; }
  const details = document.querySelector<HTMLElement>('#run-result')!;
  const detailSignature = JSON.stringify({ status, counters: run.counters, error: run.error });
  if (details.dataset.signature !== detailSignature) {
    details.dataset.signature = detailSignature; details.replaceChildren();
    const description = document.createElement('p');
    description.textContent = live ? 'Le bilan détaillé sera disponible à la fin. Les compteurs affichent uniquement les extensions entièrement validées.' : label;
    details.append(description);
    if (!live) {
      const summary = syncSummary(run.counters);
      if (summary.coverage) { const coverage = document.createElement('p'); coverage.textContent = coverageText(summary.coverage); details.append(coverage); }
      if (summary.diagnostics.length) {
        const list = document.createElement('ul');
        for (const item of summary.diagnostics) { const line = document.createElement('li'); line.textContent = `${item.label} : ${item.count.toLocaleString('fr-CA')}`; list.append(line); }
        details.append(list);
      }
      const pre = document.createElement('pre'); pre.textContent = JSON.stringify(run.counters ?? {}, null, 2); details.append(pre);
    }
    if (run.error) { const error = document.createElement('pre'); error.className = 'notice error'; error.textContent = JSON.stringify(run.error, null, 2); details.append(error); }
  }
  explorer?.update(run.checkpoint);
}
async function follow(id: string, current: number) {
  if (disposed || current !== generation) return;
  pollInFlight = true;
  const began = performance.now();
  requestController = new AbortController();
  try {
    const run = await api(`/api/sync/${encodeURIComponent(id)}`, undefined, requestController.signal);
    if (current !== generation || disposed) return;
    document.querySelector<HTMLElement>('#tracking-error')!.hidden = true;
    updateRun(run);
    if (['queued', 'running'].includes(String(run.status))) timer = setTimeout(() => { void follow(id, current); }, Math.max(0, (document.visibilityState === 'hidden' ? 5000 : 1000) - (performance.now() - began)));
  } catch (error) {
    if (current !== generation || disposed) return;
    const message = document.querySelector<HTMLElement>('#tracking-error')!;
    const permanent = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429;
    message.hidden = false; message.textContent = `${error instanceof Error ? error.message : 'Lecture impossible.'} ${permanent ? 'Vérifiez l’identifiant puis utilisez « Consulter ».' : 'Le suivi va réessayer automatiquement.'}`;
    setText('#live-indicator', 'Connexion au suivi interrompue');
    // Une requête à la fois, y compris lorsque le réseau ralentit.
    if (!permanent) timer = setTimeout(() => { void follow(id, current); }, error instanceof ApiError && error.status === 429 ? 5000 : 1000);
  } finally { if (current === generation) pollInFlight = false; }
}
function track(id: string) {
  if (!validRunId(id)) return;
  if (timer) clearTimeout(timer); requestController?.abort(); generation++;
  if (id !== trackedId) {
    activeRun = undefined;
    setText('#metric-sets', '—'); setText('#metric-cards', '—'); setText('#metric-clock', '00:00:00');
    explorer?.update(undefined);
  }
  trackedId = id;
  setText('#live-indicator', 'Connexion à l’exécution…');
  try { localStorage.setItem('pokeledger-admin.runId', id); } catch { /* stockage facultatif, aucun token */ }
  void follow(id, generation);
}
trackForm?.addEventListener('submit', event => {
  event.preventDefault(); const id = String(new FormData(trackForm).get('runId') ?? '').trim();
  if (!validRunId(id)) { const message = document.querySelector<HTMLElement>('#tracking-error')!; message.textContent = 'Cet identifiant est invalide.'; message.hidden = false; return; }
  track(id);
});
syncForm?.addEventListener('submit', async event => {
  event.preventDefault(); const button = document.querySelector<HTMLButtonElement>('#start-sync')!;
  const message = document.querySelector<HTMLElement>('#sync-message')!;
  button.disabled = true; button.textContent = 'Envoi en cours…'; message.hidden = true;
  try {
    const response = await api('/api/sync', { mode: new FormData(syncForm).get('mode') });
    if (typeof response.runId !== 'string' || !validRunId(response.runId)) throw new Error('Aucun identifiant valide reçu.');
    document.querySelector<HTMLInputElement>('#run-id')!.value = response.runId;
    syncDialog?.close(); message.textContent = 'Synchronisation acceptée. Le suivi est lancé.'; message.className = 'notice'; message.hidden = false;
    track(response.runId);
  } catch (error) { message.textContent = error instanceof Error ? error.message : 'Échec de la demande.'; message.className = 'notice error'; message.hidden = false; syncDialog?.close(); }
  finally { button.disabled = false; button.textContent = 'Lancer la synchronisation'; }
});
document.querySelector('#copy-run')?.addEventListener('click', () => {
  if (!trackedId) return;
  void navigator.clipboard.writeText(trackedId).then(() => setText('#copy-run', 'Identifiant copié')).catch(() => {
    document.querySelector<HTMLInputElement>('#run-id')?.select();
  });
});
if (trackForm) {
  try {
    const saved = localStorage.getItem('pokeledger-admin.runId');
    if (saved && validRunId(saved)) { document.querySelector<HTMLInputElement>('#run-id')!.value = saved; track(saved); }
  } catch { /* le suivi manuel reste disponible */ }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !pollInFlight && trackedId && ['queued', 'running'].includes(String(activeRun?.status))) {
    if (timer) clearTimeout(timer); void follow(trackedId, generation);
  }
});
const clockTimer = trackForm ? setInterval(updateClock, 1000) : undefined;
const checkSession = () => { void api('/api/session').catch(() => {}); };
const sessionTimer = setInterval(checkSession, 30_000);
window.addEventListener('focus', checkSession);
window.addEventListener('pagehide', () => {
  disposed = true; generation++; if (timer) clearTimeout(timer); if (clockTimer) clearInterval(clockTimer); clearInterval(sessionTimer); requestController?.abort(); explorer?.dispose();
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
const apkDialog = document.querySelector<HTMLDialogElement>('#apk-dialog');
const apkForm = document.querySelector<HTMLFormElement>('#apk-form');
document.querySelector('#open-apk')?.addEventListener('click', () => apkDialog?.showModal());
const apkFile = document.querySelector<HTMLInputElement>('#apk-file');
const apkVersion = document.querySelector<HTMLInputElement>('#apk-version');
apkFile?.addEventListener('change', () => {
  const guessed = /(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(apkFile.files?.[0]?.name ?? '')?.[1];
  if (guessed && apkVersion && !apkVersion.value) apkVersion.value = guessed;
});
apkForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const file = apkFile?.files?.[0];
  const version = apkVersion?.value.trim() ?? '';
  const message = document.querySelector<HTMLElement>('#apk-message')!;
  const button = document.querySelector<HTMLButtonElement>('#send-apk')!;
  if (!file) return;
  button.disabled = true; button.textContent = 'Téléversement…'; message.hidden = true;
  try {
    const csrf = await getCsrfToken();
    const response = await fetch('/api/apk', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', body: file,
      headers: { 'Content-Type': 'application/vnd.android.package-archive', Accept: 'application/json', 'X-CSRF-Token': csrf, 'X-Apk-Version': version },
      signal: AbortSignal.timeout(15 * 60_000),
    });
    if (response.status === 401) { location.assign('/login'); return; }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof result.message === 'string' ? result.message : `Erreur HTTP ${response.status}`);
    location.reload();
  } catch (error) {
    message.textContent = error instanceof Error ? error.message : 'Le téléversement a échoué.'; message.hidden = false;
  } finally { button.disabled = false; button.textContent = 'Téléverser'; }
});
const logoutForm = document.querySelector<HTMLFormElement>('form[action="/logout"]');
logoutForm?.addEventListener('submit', async event => {
  event.preventDefault(); const button = logoutForm.querySelector<HTMLButtonElement>('button')!; button.disabled = true;
  let message = logoutForm.querySelector<HTMLElement>('[role="alert"]');
  if (!message) { message = document.createElement('p'); message.setAttribute('role', 'alert'); logoutForm.append(message); }
  message.textContent = '';
  try { await api('/logout', {}); try { localStorage.removeItem('pokeledger-admin.runId'); } catch { /* facultatif */ } location.assign('/login'); }
  catch (error) { message.textContent = error instanceof Error ? error.message : 'Déconnexion impossible. Réessayez.'; }
  finally { button.disabled = false; }
});
