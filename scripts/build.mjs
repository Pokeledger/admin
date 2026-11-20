import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/client.ts'], bundle: true, minify: true, outfile: 'dist/client.js', target: 'es2022' });
await copyFile('src/style.css', 'dist/style.css');
