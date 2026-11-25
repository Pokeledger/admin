// Fixture de QA visuelle, jamais copiée dans l’image Docker, aucune donnée réelle.
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/server.ts';
import { UpstreamError } from '../src/upstream.ts';
let active = false;
let reads = 0;
const previewKey = randomBytes(32).toString('hex');
const app = await createApp({ key: previewKey, origin: 'http://localhost:3002', secure: false, api: {
  login: async (identifier, password) => {
    if (identifier !== 'demo-admin' || password !== 'local-preview-only') throw new UpstreamError(401);
    active = true;
    return { token: 'synthetic-qa-token', expiresAt: new Date(Date.now() + 3600_000).toISOString(), user: { username: 'Compte de démonstration', role: 'admin' } };
  },
  session: async () => { if (!active) throw new UpstreamError(401); return { userId: 'synthetic-admin', role: 'admin' }; },
  listSets: async () => ({ items: [] }),
  listCards: async (_token, _setId, page, pageSize) => ({ items: [], page, pageSize, total: 0 }),
  logout: async () => { active = false; },
  startSync: async () => { reads = 0; return { runId: 'demo-20261120' }; },
  getSync: async (_token, id) => {
    if (id !== 'demo-20261120') throw new UpstreamError(404);
    reads++;
    return { id, mode: 'incremental', status: reads < 2 ? 'running' : 'completed', created_at: new Date().toISOString(), started_at: new Date().toISOString(), finished_at: reads < 2 ? null : new Date().toISOString(), counters: { setsProcessed: 3, cardsUpserted: 248 }, error: null };
  },
} });
await app.listen({ port: 3002, host: '127.0.0.1' });
console.log('QA avec services simulés : http://localhost:3002');
