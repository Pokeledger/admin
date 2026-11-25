import { getCsrfToken } from './csrf.ts';
const form = document.querySelector<HTMLFormElement>('form[action="/login"]');
form?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector<HTMLButtonElement>('button')!;
  const message = document.querySelector<HTMLElement>('#login-message')!;
  button.disabled = true;
  button.textContent = 'Connexion en cours…';
  message.hidden = true;
  try {
    const data = new FormData(form);
    const csrf = await getCsrfToken();
    const response = await fetch('/login', {
      method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ identifier: data.get('identifier'), password: data.get('password') }),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message ?? 'La connexion a échoué. Réessayez.');
    if (result.redirect !== '/') throw new Error('Réponse de connexion invalide.');
    location.assign('/');
  } catch (error) {
    message.textContent = error instanceof Error ? error.message : 'Connexion impossible. Réessayez.';
    message.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Se connecter';
  }
});
