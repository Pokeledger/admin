import Fastify from 'fastify';
import { validSetId } from './catalog.ts';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionCodec, newCsrf } from './security.ts';
import type { PortalSession } from './security.ts';
import type { ApiClient } from './upstream.ts';
import { UpstreamError } from './upstream.ts';
import { login, dashboard, docs } from './views.ts';
import { ApkError, latestApk, MAX_APK_BYTES, saveApk } from './apk.ts';
import type { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';

export interface PortalConfig { key: string; origin: string; secure: boolean; api: ApiClient; apkDir?: string }
const root = fileURLToPath(new URL('../', import.meta.url));
const swaggerRoot = dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));
const fontRoot = dirname(createRequire(import.meta.url).resolve('@fontsource/manrope/package.json'));
const COOKIE_NAME = 'pl_admin';
const messages: Record<number, string> = {
  400: 'La demande est invalide.', 401: 'La session a expiré. Reconnectez-vous.',
  403: 'Accès réservé aux administrateurs.', 404: 'Exécution introuvable.',
  429: 'Trop de tentatives. Réessayez plus tard.',
  502: 'Un service a renvoyé une réponse invalide.', 503: 'Un service est indisponible. Réessayez.',
};
export async function createApp(config: PortalConfig) {
  const origin = new URL(config.origin).origin;
  if (config.origin !== origin || (config.secure && !origin.startsWith('https://'))) throw new Error('PUBLIC_ORIGIN must be an origin; HTTPS is required for secure cookies');
  const codec = createSessionCodec(config.key);
  const app = Fastify({ logger: false, bodyLimit: 8192, trustProxy: false });
  await app.register(cookie);
  await app.register(rateLimit, { max: 180, timeWindow: '1 minute' });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });
  const sessions = new WeakMap<object, PortalSession>();
  const sessionFor = (request: object) => sessions.get(request)!;
  const setCookie = (reply: import('fastify').FastifyReply, session: PortalSession) => reply.setCookie(COOKIE_NAME, codec.seal(session), {
    path: '/', httpOnly: true, sameSite: 'strict', secure: config.secure,
    expires: new Date(session.expiresAt),
  });
  const clear = (reply: import('fastify').FastifyReply) => reply.clearCookie(COOKIE_NAME, { path: '/', httpOnly: true, secure: config.secure, sameSite: 'strict' });
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://cdn.cardex-api.dev; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'X-Frame-Options': 'DENY',
    });
    if (config.secure) reply.header('Strict-Transport-Security', 'max-age=31536000');
    const path = request.url.split('?')[0];
    // Aucun token, mot de passe ou code CSRF n'est accepté dans une URL.
    if (request.url.includes('?') && path !== '/api/catalog/cards') return reply.code(400).send({ message: messages[400] });
    const session = codec.open(request.cookies[COOKIE_NAME]);
    if (session) sessions.set(request, session);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== origin) {
      return reply.code(403).send({ message: 'Origine de la demande refusée.' });
    }
    // L'APK Android de production se télécharge sans connexion (bouton de la page de connexion) ; le téléverser reste réservé aux administrateurs.
    if (['/login', '/login.js', '/csrf', '/style.css', '/health/live', '/apk/download'].includes(path)) return;
    if (!session?.token) {
      clear(reply);
      return path.startsWith('/api/') || path.startsWith('/openapi/') || path.startsWith('/assets/')
        ? reply.code(401).send({ message: messages[401] }) : reply.redirect('/login');
    }
    try {
      const current = await config.api.session(session.token);
      if (current.role !== 'admin') throw new UpstreamError(403);
    } catch (error) {
      if (error instanceof UpstreamError && [401, 403].includes(error.status)) {
        clear(reply);
        if (path.startsWith('/api/') || path.startsWith('/openapi/') || path.startsWith('/assets/')) return reply.code(error.status).send({ message: messages[error.status] });
        return reply.redirect('/login');
      }
      throw error;
    }
  });
  app.addHook('preHandler', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    const body = request.body as Record<string, unknown> | undefined;
    const csrf = request.headers['x-csrf-token'] ?? body?.csrf;
    if (!sessionFor(request) || csrf !== sessionFor(request).csrf) return reply.code(403).send({ message: 'La vérification de sécurité a échoué. Rechargez la page.' });
  });
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof UpstreamError ? (error.status >= 500 ? (error.status === 503 ? 503 : 502) : error.status) : (typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500);
    if ([401, 403].includes(status) && error instanceof UpstreamError) clear(reply);
    // Les erreurs brutes, credentials et en-têtes ne sont jamais journalisés/renvoyés.
    reply.code(status).send({ message: messages[status] ?? 'Une erreur est survenue. Réessayez.' });
  });
  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/style.css', async (_request, reply) => reply.type('text/css').send(await readFile(join(root, 'dist/style.css'))));
  app.get('/login.js', async (_request, reply) => reply.type('application/javascript').send(await readFile(join(root, 'dist/login.js'))));
  app.get('/csrf', async (request, reply) => {
    const session = sessionFor(request);
    if (!session) return reply.code(401).send({ message: messages[401] });
    return { csrf: session.csrf };
  });
  app.get('/login', async (request, reply) => {
    const existing = sessionFor(request);
    if (existing?.token) {
      try {
        const current = await config.api.session(existing.token);
        if (current.role === 'admin') return reply.redirect('/');
      } catch (error) {
        if (!(error instanceof UpstreamError && [401, 403].includes(error.status))) throw error;
      }
    }
    // Réutiliser le nonce avant connexion : un second onglet ou une requête HEAD
    // ne doit pas invalider le formulaire déjà affiché.
    const session: PortalSession = existing && !existing.token ? existing : { csrf: newCsrf(), expiresAt: Date.now() + 15 * 60_000 };
    setCookie(reply, session);
    return reply.type('text/html').send(login(session.csrf, '', await latestApk(config.apkDir)));
  });
  app.post<{ Body: { identifier?: string; password?: string } }>('/login', {
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { identifier, password } = request.body ?? {};
    const apk = await latestApk(config.apkDir);
    const csrf = sessionFor(request).csrf;
    const json = request.headers.accept?.includes('application/json');
    const refuse = (status: number, message: string) => json
      ? reply.code(status).send({ message })
      : reply.code(status).type('text/html').send(login(csrf, message, apk));
    if (typeof identifier !== 'string' || !identifier.trim() || identifier.length > 320 || typeof password !== 'string' || !password || password.length > 1024) return refuse(400, 'Renseignez votre identifiant et votre mot de passe.');
    let result: Awaited<ReturnType<ApiClient['login']>>;
    try { result = await config.api.login(identifier, password); }
    catch (error) {
      if (error instanceof UpstreamError && [400, 401, 429].includes(error.status)) return refuse(error.status, error.status === 429 ? messages[429] : 'Identifiant ou mot de passe incorrect.');
      throw error;
    }
    if (!result || typeof result.token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(result.token)) throw new UpstreamError(502);
    try {
      // On ne fait pas confiance au rôle renvoyé à la connexion : Core relit auth.sessions.
      const current = await config.api.session(result.token);
      if (current.role !== 'admin') throw new UpstreamError(403);
    } catch (error) {
      try { await config.api.logout(result.token); } catch { /* échec explicite, aucune session portail ouverte */ }
      if (error instanceof UpstreamError && [401, 403].includes(error.status)) return refuse(403, messages[403]);
      throw error;
    }
    const expiresAt = Date.parse(result.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || typeof result.user?.username !== 'string') throw new UpstreamError(502);
    setCookie(reply, { token: result.token, username: result.user.username, csrf: newCsrf(), expiresAt });
    return json ? reply.send({ redirect: '/' }) : reply.redirect('/', 303);
  });
  app.post('/logout', async (request, reply) => {
    try { await config.api.logout(sessionFor(request).token!); }
    catch (error) { if (!(error instanceof UpstreamError && error.status === 401)) throw error; }
    clear(reply);
    return request.headers.accept?.includes('application/json') ? reply.send({ redirect: '/login' }) : reply.redirect('/login', 303);
  });
  app.get('/', async (request, reply) => { const s = sessionFor(request); return reply.type('text/html').send(dashboard(s.csrf, s.username!, await latestApk(config.apkDir), Boolean(config.apkDir))); });
  // Corps brut, lu en flux : l'APK n'est jamais chargé entier en mémoire.
  app.addContentTypeParser('application/vnd.android.package-archive', (_request, payload, done) => done(null, payload));
  // Téléversement réservé aux administrateurs (onRequest), avec Origin et CSRF (preHandler) comme toute écriture.
  app.post('/api/apk', { bodyLimit: MAX_APK_BYTES }, async (request, reply) => {
    if (!config.apkDir) return reply.code(503).send({ message: 'Le dossier des APK n’est pas configuré sur ce serveur (APK_DIR).' });
    const declared = Number(request.headers['content-length']);
    if (!Number.isSafeInteger(declared) || declared <= 0) return reply.code(411).send({ message: 'La taille du fichier est requise.' });
    if (declared > MAX_APK_BYTES) return reply.code(413).send({ message: `L’APK dépasse ${MAX_APK_BYTES / 1_048_576} Mo.` });
    const version = request.headers['x-apk-version'];
    try {
      return reply.code(201).send(await saveApk(config.apkDir, typeof version === 'string' ? version : '', request.body as Readable));
    } catch (error) {
      if (error instanceof ApkError) return reply.code(error.status).send({ message: error.message });
      throw error;
    }
  });
  // Informations de l'APK pour le portail (administrateurs) ; le téléchargement lui-même est public.
  app.get('/api/apk', async (_request, reply) => {
    const apk = await latestApk(config.apkDir);
    if (!apk) return reply.code(404).send({ message: 'Aucun APK de production n’est déposé sur le serveur.' });
    const { path: _path, ...info } = apk;
    return info;
  });
  app.get('/apk/download', async (_request, reply) => {
    const apk = await latestApk(config.apkDir);
    if (!apk) return reply.code(404).type('text/plain; charset=utf-8').send('Aucun APK de production n’est déposé sur le serveur.');
    return reply.headers({
      'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': String(apk.size),
      'Content-Disposition': `attachment; filename="${apk.fileName}"`, 'X-Checksum-SHA256': apk.sha256,
    }).send(createReadStream(apk.path));
  });
  app.get('/api/session', async (request) => ({ username: sessionFor(request).username }));
  for (const service of ['auth', 'core'] as const) {
    app.get(`/docs/${service}`, async (request, reply) => { const s = sessionFor(request); return reply.type('text/html').send(docs(service, s.csrf, s.username!)); });
    app.get(`/openapi/${service}.json`, async (_request, reply) => reply.type('application/json').send(await readFile(join(root, `openapi/${service}.json`))));
  }
  const assets: Record<string, [string, string]> = {
    'client.js': [join(root, 'dist/client.js'), 'application/javascript'],
    'manrope-400.woff2': [join(fontRoot, 'files/manrope-latin-400-normal.woff2'), 'font/woff2'],
    'manrope-600.woff2': [join(fontRoot, 'files/manrope-latin-600-normal.woff2'), 'font/woff2'],
    'manrope-700.woff2': [join(fontRoot, 'files/manrope-latin-700-normal.woff2'), 'font/woff2'],
    'manrope-800.woff2': [join(fontRoot, 'files/manrope-latin-800-normal.woff2'), 'font/woff2'],
    'swagger-ui.css': [join(swaggerRoot, 'swagger-ui.css'), 'text/css'],
    'swagger-ui-bundle.js': [join(swaggerRoot, 'swagger-ui-bundle.js'), 'application/javascript'],
  };
  app.get<{ Params: { name: string } }>('/assets/:name', async (request, reply) => {
    const asset = Object.hasOwn(assets, request.params.name) ? assets[request.params.name] : undefined;
    if (!asset) return reply.code(404).send({ message: 'Fichier introuvable.' });
    return reply.type(asset[1]).send(await readFile(asset[0]));
  });
  app.get('/api/catalog/sets', async request => config.api.listSets(sessionFor(request).token!));
  app.get<{ Querystring: Record<string, unknown> }>('/api/catalog/cards', async (request, reply) => {
    const query = request.query;
    const permitted = ['setId', 'page', 'pageSize', 'name'];
    const page = query.page === undefined ? 1 : Number(query.page);
    const pageSize = query.pageSize === undefined ? 24 : Number(query.pageSize);
    if (Object.keys(query).some(key => !permitted.includes(key)) || !validSetId(query.setId)
      || (query.page !== undefined && (typeof query.page !== 'string' || !/^[1-9][0-9]*$/.test(query.page)))
      || (query.pageSize !== undefined && (typeof query.pageSize !== 'string' || !/^[1-9][0-9]*$/.test(query.pageSize)))
      || !Number.isSafeInteger(page) || page < 1 || page > 10000
      || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
      || (query.name !== undefined && (typeof query.name !== 'string' || !query.name.trim() || query.name.length > 100))) {
      return reply.code(400).send({ message: 'Les paramètres du catalogue sont invalides.' });
    }
    return config.api.listCards(sessionFor(request).token!, query.setId, page, pageSize, query.name as string | undefined);
  });
  app.post<{ Body: { mode?: string } }>('/api/sync', async (request, reply) => {
    const mode = request.body?.mode;
    if (mode !== 'full' && mode !== 'incremental') return reply.code(400).send({ message: messages[400] });
    const result = await config.api.startSync(sessionFor(request).token!, mode);
    if (!result || typeof result.runId !== 'string') throw new UpstreamError(502);
    return reply.code(202).send(result);
  });
  app.get<{ Params: { id: string } }>('/api/sync/:id', async (request, reply) => {
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(request.params.id)) return reply.code(400).send({ message: messages[400] });
    return config.api.getSync(sessionFor(request).token!, request.params.id);
  });
  return app;
}
