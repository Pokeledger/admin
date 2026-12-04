import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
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
