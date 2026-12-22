import * as fs from 'node:fs';
import * as path from 'node:path';

export type LocalProvider = Record<string, any> & {
  id: string;
  name: string;
  short: string;
  runtime: 'builtin' | 'worker';
  builtin: boolean;
  worker?: string;
  vocab_dir?: string;
  model_layout?: 'separate' | 'embedded';
  variants?: { id: string; label?: string; short?: string }[];
  default_variant?: string;
  assets?: Record<string, any>;
  requirements?: Record<string, any>;
};

export type ProvidersManifest = {
  schema: number;
  asset_repo?: string;
  cloud: Record<string, any>[];
  local: LocalProvider[];
};

let cached: ProvidersManifest | null = null;

function candidates(): string[] {
  const out: string[] = [];
  if (process.env.COSYVOICE_PROVIDERS_FILE) out.push(process.env.COSYVOICE_PROVIDERS_FILE);
  if (process.resourcesPath) {
    out.push(path.join(process.resourcesPath, 'providers.json'));
    out.push(path.join(process.resourcesPath, 'backend', 'server', 'providers.json'));
  }
  out.push(path.resolve(__dirname, '..', 'shared', 'providers.json'));
  out.push(path.resolve(__dirname, '..', '..', 'studio', 'shared', 'providers.json'));
  return out;
}

export function readManifest(): ProvidersManifest {
  if (cached) return cached;
  for (const file of candidates()) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (data && Array.isArray(data.local) && Array.isArray(data.cloud)) {
        cached = data as ProvidersManifest;
        return cached;
      }
    } catch { /* next */ }
  }
  cached = { schema: 1, cloud: [], local: [] };
  return cached;
}

export function localProviders(): LocalProvider[] {
  return readManifest().local;
}

export function externalProviders(): LocalProvider[] {
  return localProviders().filter((p) => !p.builtin && p.runtime !== 'builtin');
}

export function providerById(id: string): LocalProvider | undefined {
  return localProviders().find((p) => p.id === id);
}

export function providerVariants(p: LocalProvider): string[] {
  return (p.variants || []).map((v) => v.id);
}
