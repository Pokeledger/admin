import { createApp } from './server.ts';
import { createApiClient } from './upstream.ts';
const secure = process.env.COOKIE_SECURE !== 'false';
if (process.env.NODE_ENV === 'production' && !secure && process.env.ALLOW_LOCAL_HTTP !== 'true') throw new Error('Production requires secure cookies; ALLOW_LOCAL_HTTP=true is reserved for loopback development');
const app = await createApp({
  key: process.env.SESSION_KEY ?? '', origin: process.env.PUBLIC_ORIGIN ?? 'http://localhost:3002', secure,
  apkDir: process.env.APK_DIR || undefined,
  api: createApiClient(process.env.AUTH_BASE_URL ?? 'http://localhost:3001', process.env.CORE_BASE_URL ?? 'http://localhost:3000'),
});
const port = Number(process.env.PORT ?? 3002);
await app.listen({ port, host: process.env.HOST ?? '127.0.0.1' });
console.log(`PokeLedger Admin: ${process.env.PUBLIC_ORIGIN ?? 'http://localhost:3002'}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void app.close(); });
