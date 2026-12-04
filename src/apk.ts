import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

// APK Android de production déposé sur le serveur (jamais dans le dépôt) : `pokeledger-<x.y.z>.apk` dans APK_DIR.
// Seul un nom de ce format est servi ; aucun chemin venant de la requête n'est lu.
export interface ApkInfo { fileName: string; version: string; size: number; sha256: string; modifiedAt: string }
const NAME = /^pokeledger-(\d{1,4})\.(\d{1,4})\.(\d{1,4})\.apk$/;
const cache = new Map<string, string>();

export function apkVersion(fileName: string): number[] | undefined {
  const match = NAME.exec(fileName);
  return match ? match.slice(1).map(Number) : undefined;
}
const newer = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

/** Le plus récent APK du dossier, ou undefined : dossier absent, vide ou illisible (rien n'est inventé). */
export async function latestApk(dir: string | undefined): Promise<(ApkInfo & { path: string }) | undefined> {
  if (!dir) return undefined;
  let names: string[];
  try { names = await readdir(dir); } catch { return undefined; }
  const candidates = names.flatMap(name => { const version = apkVersion(name); return version ? [{ name, version }] : []; })
    .sort((a, b) => newer(b.version, a.version));
  for (const { name, version } of candidates) {
    const path = join(dir, name);
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size === 0) continue;
      const key = `${path}:${info.size}:${info.mtimeMs}`;
      let digest = cache.get(key);
      if (!digest) { digest = await sha256(path); cache.clear(); cache.set(key, digest); }
      return { path, fileName: name, version: version.join('.'), size: info.size, sha256: digest, modifiedAt: info.mtime.toISOString() };
    } catch { continue; }
  }
  return undefined;
}

export const MAX_APK_BYTES = 200 * 1024 * 1024;
export const APK_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
export class ApkError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/**
 * Enregistre l'APK téléversé sous `pokeledger-<version>.apk`, puis retire les autres : un seul APK est servi.
 * Écrit d'abord un fichier temporaire du même dossier ; rien ne remplace l'APK en place tant que le fichier reçu
 * n'est pas complet, sous la limite de taille et au format ZIP (un APK est une archive ZIP). La signature Android
 * n'est pas vérifiable ici : l'administrateur qui téléverse en répond.
 */
export async function saveApk(dir: string, version: string, body: AsyncIterable<Buffer | Uint8Array>, maxBytes = MAX_APK_BYTES): Promise<ApkInfo> {
  if (!APK_VERSION.test(version)) throw new ApkError(400, 'Indiquez la version de l’APK au format x.y.z.');
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.upload-${randomUUID()}`);
  const handle = await open(temp, 'wx');
  const hash = createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  let closed = false;
  try {
    for await (const piece of body) {
      const chunk = Buffer.from(piece);
      size += chunk.length;
      if (size > maxBytes) throw new ApkError(413, `L’APK dépasse ${Math.round(maxBytes / 1_048_576)} Mo.`);
      if (head.length < ZIP_MAGIC.length) head = Buffer.concat([head, chunk]).subarray(0, ZIP_MAGIC.length);
      hash.update(chunk);
      await handle.write(chunk);
    }
    if (size === 0 || !head.equals(ZIP_MAGIC)) throw new ApkError(400, 'Ce fichier n’est pas un APK.');
    await handle.close(); closed = true;
    const fileName = `pokeledger-${version}.apk`;
    await rename(temp, join(dir, fileName));
    for (const other of await readdir(dir)) if (other !== fileName && apkVersion(other)) await rm(join(dir, other), { force: true });
    const info = await stat(join(dir, fileName));
    return { fileName, version, size, sha256: hash.digest('hex'), modifiedAt: info.mtime.toISOString() };
  } finally {
    if (!closed) await handle.close().catch(() => {});
    await rm(temp, { force: true });
  }
}
