import type { CatalogSet, CatalogPage } from './catalog.ts';
export class UpstreamError extends Error {
  status: number;
  constructor(status: number) { super('Upstream request failed'); this.status = status; }
}
export interface ApiClient {
  login(identifier: string, password: string): Promise<{ token: string; expiresAt: string; user: { username: string; role: string } }>;
  session(token: string): Promise<{ userId: string; role: string }>;
  logout(token: string): Promise<void>;
  startSync(token: string, mode: string): Promise<{ runId: string }>;
  getSync(token: string, runId: string): Promise<Record<string, unknown>>;
  listSets(token: string): Promise<{ items: CatalogSet[] }>;
  listCards(token: string, setId: string, page: number, pageSize: number, name?: string): Promise<CatalogPage>;
}
export function createApiClient(authBase: string, coreBase: string): ApiClient {
  for (const base of [authBase, coreBase]) {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid upstream URL');
  }
  async function call(base: string, path: string, token?: string, body?: unknown) {
    let response: Response;
    try {
      response = await fetch(new URL(path, base), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
    } catch { throw new UpstreamError(503); }
    if (!response.ok) throw new UpstreamError(response.status);
    if (response.status === 204) return undefined;
    try { return await response.json(); } catch { throw new UpstreamError(502); }
  }
  return {
    login: (identifier, password) => call(authBase, '/auth/login', undefined, { identifier, password }),
    session: token => call(coreBase, '/admin/session', token),
    logout: token => call(authBase, '/auth/logout', token, {}),
    startSync: (token, mode) => call(coreBase, '/admin/catalog/sync', token, { mode }),
    getSync: (token, runId) => call(coreBase, `/admin/catalog/sync/${encodeURIComponent(runId)}`, token),
    listSets: token => call(coreBase, '/sets', token),
    listCards: (token, setId, page, pageSize, name) => {
      const query = new URLSearchParams({ setId, page: String(page), pageSize: String(pageSize) });
      if (name) query.set('name', name);
      return call(coreBase, `/catalog/cards?${query}`, token);
    },
  };
}
