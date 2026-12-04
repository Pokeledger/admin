import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApkError, saveApk } from '../src/apk.ts';
async function* chunks(...parts: Buffer[]) { for (const part of parts) yield part; }
test('an APK over the size limit is refused and leaves nothing behind', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(saveApk(dir, '1.1.0', chunks(Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(20)), 16),
    (error: unknown) => error instanceof ApkError && error.status === 413);
  assert.deepEqual(await readdir(dir), []);
});
test('the ZIP signature split across chunks is still recognised; an empty file is refused', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = await saveApk(dir, '2.0.0', chunks(Buffer.from([0x50, 0x4b]), Buffer.from([0x03, 0x04, 0x00])));
  assert.equal(saved.size, 5); assert.deepEqual(await readdir(dir), ['pokeledger-2.0.0.apk']);
  await assert.rejects(saveApk(dir, '2.0.1', chunks()), (error: unknown) => error instanceof ApkError && error.status === 400);
  assert.deepEqual(await readdir(dir), ['pokeledger-2.0.0.apk']);
});
