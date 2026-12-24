// Test helper: bundle one TypeScript module (electron/ or src/) to CommonJS with
// esbuild and require it, so unit tests run without a full tsc build and
// without Electron. Bundles land in node_modules/.cache/cosy-tests so that
// externals (ws, electron) resolve from the project's node_modules.
//   import { load } from './_load.mjs';
//   const { polish } = load('electron/cloud/deepseek.ts');
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';

const require = createRequire(import.meta.url);
export const ROOT = resolve(import.meta.dirname, '..', '..');
const OUT = join(ROOT, 'node_modules', '.cache', 'cosy-tests');
mkdirSync(OUT, { recursive: true });

export function load(rel) {
  const name = basename(rel).replace(/\.[cm]?tsx?$/, '');
  const outfile = join(OUT, `${name}-${process.pid}-${Math.random().toString(36).slice(2)}.cjs`);
  buildSync({
    entryPoints: [join(ROOT, rel)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile,
    external: ['electron', 'ws'],
    logLevel: 'error',
  });
  return require(outfile);
}

/** Bundle a virtual entry so a test can share one instance of several modules. */
export function loadEntry(source) {
  const outfile = join(OUT, `entry-${process.pid}-${Math.random().toString(36).slice(2)}.cjs`);
  buildSync({
    stdin: { contents: source, resolveDir: ROOT, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile,
    external: ['electron', 'ws'],
    logLevel: 'error',
  });
  return require(outfile);
}
