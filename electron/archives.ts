import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export function sevenZipTool(): string | null {
  const bundled = path.resolve(process.resourcesPath || '', 'tools', '7za.exe');
  const fallback = path.resolve(__dirname, '..', 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
  const tool = fs.existsSync(bundled) ? bundled : fallback;
  return fs.existsSync(tool) ? tool : null;
}

function archiveEntryCount(tool: string, archivePath: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(tool, ['l', '-slt', archivePath], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    p.stdout?.on('data', (d) => { out += String(d); });
    p.on('exit', () => {
      const sep = out.indexOf('----------');
      const body = sep >= 0 ? out.slice(sep) : '';
      resolve((body.match(/^Path = /gm) || []).length);
    });
    p.on('error', () => resolve(0));
  });
}

export async function extractArchive(
  archivePath: string,
  destDir: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<number> {
  const tool = sevenZipTool();
  if (!tool || signal?.aborted) return 1;
  fs.mkdirSync(destDir, { recursive: true });
  const total = await archiveEntryCount(tool, archivePath);
  if (signal?.aborted) return 1;
  return new Promise<number>((resolve) => {
    const p = spawn(tool, ['x', '-y', '-bb1', `-o${destDir}`, archivePath], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const onAbort = (): void => { p.kill(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let seen = 0;
    let buf = '';
    let lastSent = 0;
    const cleanup = (): void => { signal?.removeEventListener('abort', onAbort); };
    const onChunk = (chunk: Buffer) => {
      buf += String(chunk);
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('- ')) continue;
        seen += 1;
      }
      if (total > 0 && onProgress) {
        const now = Date.now();
        if (now - lastSent > 120) {
          lastSent = now;
          onProgress(Math.min(99, Math.round((seen / total) * 100)));
        }
      }
    };
    p.stdout?.on('data', onChunk);
    p.stderr?.on('data', onChunk);
    onProgress?.(0);
    p.on('exit', (c) => {
      cleanup();
      if (buf.startsWith('- ')) seen += 1;
      if (!signal?.aborted && total > 0) onProgress?.(Math.min(99, Math.round((seen / total) * 100)));
      resolve(signal?.aborted ? 1 : (c ?? 1));
    });
    p.on('error', () => { cleanup(); resolve(1); });
  });
}

export function collapseSingleRoot(dir: string): string {
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch { return dir; }
  if (entries.length === 1 && fs.statSync(path.join(dir, entries[0])).isDirectory()) {
    return path.join(dir, entries[0]);
  }
  return dir;
}

/** Extract a .tar.gz using Windows' bundled bsdtar (fall back to tar on PATH). */
export function extractTarGz(archivePath: string, destDir: string): Promise<number> {
  fs.mkdirSync(destDir, { recursive: true });
  const systemTar = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'tar.exe')
    : '';
  const tool = systemTar && fs.existsSync(systemTar) ? systemTar : 'tar';
  return new Promise((resolve) => {
    const p = spawn(tool, ['-xzf', archivePath, '-C', destDir], { stdio: 'ignore' });
    p.on('exit', (c) => resolve(c ?? 1));
    p.on('error', () => resolve(1));
  });
}
