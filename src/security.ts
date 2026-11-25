import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface PortalSession {
  token?: string;
  username?: string;
  expiresAt: number;
  csrf: string;
}
export function createSessionCodec(key: string) {
  if (!/^[a-fA-F0-9]{64}$/.test(key)) throw new Error('SESSION_KEY must contain 32 random bytes encoded as 64 hex characters');
  const secret = Buffer.from(key, 'hex');
  return {
    seal(session: PortalSession) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(Buffer.from('pokeledger-admin:v1'));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
    },
    open(value?: string): PortalSession | undefined {
      try {
        if (!value || value.length > 4096) return;
        const bytes = Buffer.from(value, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from('pokeledger-admin:v1'));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const session: PortalSession = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
        if (typeof session.csrf !== 'string' || session.csrf.length !== 64 || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) return;
        if (session.token !== undefined && (typeof session.token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(session.token))) return;
        return session;
      } catch { return; }
    },
  };
}
export const newCsrf = () => randomBytes(32).toString('hex');
