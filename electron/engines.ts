// External local TTS engine installation (IndexTTS-2.5, GPT-SoVITS V5).
//
// Managed files live under <userDir>/engines/<id>/ which is the same layout the
// Python backend resolves by default; engines.json holds optional path overrides
// (the same file the backend reads). Each engine ships as one fixed-name .7z
// archive in the user's ModelScope repo, downloaded with resume/pause/cancel and
// extracted into a staging dir before swapping into place. Its Python runtime
// is a separate self-contained archive extracted to <base>/env (GPU or CPU).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RepoDownloader, DlProgress, JobHandle } from './downloader';
import { extractArchive, collapseSingleRoot } from './archives';
import { externalProviders, providerById, providerVariants, readManifest, type LocalProvider } from './manifest';

export type EngineId = string;
export type EngineEnvKind = 'gpu' | 'cpu';
export type EngineEnvState = EngineEnvKind | 'legacy' | 'none';

const ENGINE_REPO = process.env.COSYVOICE_ENV_REPO ?? readManifest().asset_repo ?? 'yuukisnow/voice-desktop-env';
const ENGINE_ENV_VERSION = 1;

export const ENGINE_IDS: EngineId[] = externalProviders().map((p) => p.id);

function engineArchive(id: string): string {
  return providerById(id)?.assets?.model?.archive || '';
}

function engineEnvArchive(id: string, kind: EngineEnvKind): string {
  return providerById(id)?.assets?.env?.[kind]?.archive || '';
}

export type EngineMeta = {
  id: EngineId;
  name: string;
  short: string;
  description: string;
  license: string;
  sizeLabel: string;
  python: string;
  sampleRate: number;
  languages: string[];
};

export const ENGINE_META: Record<EngineId, EngineMeta> = Object.fromEntries(
  externalProviders().map((p) => {
    const meta: EngineMeta = {
      id: p.id,
      name: p.name,
      short: p.short || p.name,
      description: p.description || '',
      license: p.license || '',
      sizeLabel: `${p.assets?.model?.size_label || ''}${p.assets?.env ? '；运行环境包 GPU / CPU 可选' : ''}`,
      python: p.python_label || '',
      sampleRate: Number(p.sample_rate) || 24000,
      languages: p.languages || [],
    };
    return [p.id, meta];
  }),
);

export type EnginePatch = {
  src?: string;
  models?: string;
  python?: string;
  venv?: string;
  variant?: string;
  device?: string;
  qwen_emo?: string;
  env_kind?: string;
  gpt_weights?: string;
  sovits_weights?: string;
  lora_weights?: string;
};

export type EnginePaths = {
  id: EngineId;
  base: string;
  src: string;
  models: string;
  venv: string;
  python: string;
  variant: string;
  device: string;
  qwen_emo: string;
  gpt_weights: string;
  sovits_weights: string;
  lora_weights: string;
  log: string;
};

export type EngineStatus = {
  id: EngineId;
  installed: boolean;
  envReady: boolean;
  envKind: EngineEnvState;
  envCompatible: boolean;
  gpuInstalled: boolean;
  cpuInstalled: boolean;
  gpuCompatible?: boolean;
  cpuCompatible?: boolean;
  missing: string[];
  paths: EnginePaths;
  canUninstall: boolean;
};

export function enginesRoot(userDir: string): string {
  return path.join(userDir, 'engines');
}

export function readOverrides(userDir: string): Record<string, EnginePatch> {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(userDir, 'engines.json'), 'utf-8'));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

export function resolveEnginePaths(userDir: string, id: EngineId): EnginePaths {
  const provider: LocalProvider | undefined = providerById(id);
  const ov = readOverrides(userDir)[id] || {};
  const base = path.join(enginesRoot(userDir), provider?.vocab_dir || id);
  const src = ov.src || path.join(base, 'src');
  const models = provider?.model_layout === 'separate'
    ? (ov.models || path.join(base, 'models'))
    : (ov.models || src);
  const prebuiltCandidates = {
    gpu: envKindDirStatus(base, id, 'gpu'),
    cpu: envKindDirStatus(base, id, 'cpu'),
  } as const;
  let venv: string;
  if (ov.venv) venv = ov.venv;
  else {
    const legacyMeta = readEnvMeta(path.join(base, 'env'));
    const legacyKind = legacyMeta?.kind === 'gpu' || legacyMeta?.kind === 'cpu' ? legacyMeta.kind : '';
    const pref = ov.env_kind === 'gpu' || ov.env_kind === 'cpu' ? ov.env_kind : '';
    const order: EngineEnvKind[] = [];
    const add = (k: EngineEnvKind) => { if (!order.includes(k)) order.push(k); };
    if (pref) add(pref);
    if (!pref && legacyKind) add(legacyKind);
    add('gpu');
    add('cpu');
    const pick = order.find((k) => prebuiltCandidates[k].exists && prebuiltCandidates[k].compatible)
      || order.find((k) => prebuiltCandidates[k].exists);
    venv = pick ? prebuiltCandidates[pick].path : path.join(base, 'venv');
  }
  const defaultPy = (dir: string): string => {
    const standalone = path.join(dir, 'python', 'python.exe');
    return fileExists(standalone) ? standalone : path.join(dir, 'Scripts', 'python.exe');
  };
  const python = ov.python || defaultPy(venv);
  const variants = provider ? providerVariants(provider) : [];
  const fallbackVariant = provider?.default_variant || variants[0] || '';
  const variant = variants.length ? String(ov.variant || fallbackVariant) : '';
  return {
    id, base, src, models, venv, python,
    variant: variants.includes(variant) ? variant : fallbackVariant,
    device: String(ov.device || 'auto'),
    qwen_emo: String(ov.qwen_emo || 'auto'),
    gpt_weights: String(ov.gpt_weights || ''),
    sovits_weights: String(ov.sovits_weights || ''),
    lora_weights: String(ov.lora_weights || ''),
    log: path.join(userDir, 'logs', `${id}-setup.log`),
  };
}

function fileExists(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

type EngineEnvMeta = {
  env_version?: number;
  engine?: string;
  kind?: string;
  platform?: string;
};

function readEnvMeta(dir: string): EngineEnvMeta | null {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'env-meta.json'), 'utf-8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data as EngineEnvMeta : null;
  } catch {
    return null;
  }
}

function envMetaCompatible(meta: EngineEnvMeta | null, id: EngineId, kind: EngineEnvKind): boolean {
  return !!meta
    && meta.engine === id
    && meta.kind === kind
    && Number(meta.env_version) >= ENGINE_ENV_VERSION
    && (!meta.platform || meta.platform === 'win-x64');
}

function canonicalEnvDir(base: string, kind: EngineEnvKind): string {
  return path.join(base, `env-${kind}`);
}

function envKindDirStatus(base: string, id: EngineId, kind: EngineEnvKind): { exists: boolean; compatible: boolean; path: string } {
  const canonical = canonicalEnvDir(base, kind);
  if (fileExists(path.join(canonical, 'python', 'python.exe'))) {
    return { exists: true, compatible: envMetaCompatible(readEnvMeta(canonical), id, kind), path: canonical };
  }
  // older builds stored one env at <base>/env; keep reading it until the user
  // installs or removes that runtime from the new per-kind layout.
  const legacy = path.join(base, 'env');
  if (fileExists(path.join(legacy, 'python', 'python.exe'))) {
    const meta = readEnvMeta(legacy);
    if (meta?.kind === kind) {
      return { exists: true, compatible: envMetaCompatible(meta, id, kind), path: legacy };
    }
  }
  return { exists: false, compatible: false, path: canonical };
}

function engineEnvState(userDir: string, p: EnginePaths): { kind: EngineEnvState; compatible: boolean; ready: boolean } {
  if (!fileExists(p.python)) return { kind: 'none', compatible: false, ready: false };
  const ov = readOverrides(userDir)[p.id] || {};
  if (ov.python || ov.venv) return { kind: 'legacy', compatible: true, ready: true };
  const prebuiltDirs = [path.join(p.base, 'env'), path.join(p.base, 'env-gpu'), path.join(p.base, 'env-cpu')];
  const matched = prebuiltDirs.find((d) => path.resolve(d) === path.resolve(p.venv));
  if (!matched) return { kind: 'legacy', compatible: true, ready: true };
  const meta = readEnvMeta(matched);
  const kind: EngineEnvState = meta?.kind === 'gpu' || meta?.kind === 'cpu' ? meta.kind : 'none';
  const compatible = kind !== 'none' && envMetaCompatible(meta, p.id, kind);
  return { kind, compatible, ready: compatible };
}

export function engineStatus(userDir: string, id: EngineId): EngineStatus {
  const p = resolveEnginePaths(userDir, id);
  const gpu = envKindDirStatus(p.base, id, 'gpu');
  const cpu = envKindDirStatus(p.base, id, 'cpu');
  const req = providerById(id)?.requirements || {};
  const missing: string[] = [];
  const need = (label: string, file: string): void => {
    if (!fileExists(file)) missing.push(label);
  };
  const needExists = (label: string, target: string): void => {
    if (!fs.existsSync(target)) missing.push(label);
  };
  for (const rel of (req.source || []) as string[]) {
    needExists('src/' + rel, path.join(p.src, rel));
  }
  for (const rel of (req.models || []) as string[]) {
    need('models/' + rel, path.join(p.models, rel));
  }
  const variantModels = (req.variant_models || {}) as Record<string, string[]>;
  for (const rel of variantModels[p.variant] || []) {
    need('models/' + rel, path.join(p.models, rel));
  }
  const env = engineEnvState(userDir, p);
  const envReady = fileExists(p.python) && env.ready;
  if (!envReady) missing.push('python');
  const root = path.resolve(enginesRoot(userDir)) + path.sep;
  const baseAbs = path.resolve(p.base);
  return {
    id,
    installed: missing.filter((m) => m !== 'python').length === 0,
    envReady,
    envKind: envReady ? env.kind : 'none',
    envCompatible: env.compatible,
    gpuInstalled: gpu.exists,
    cpuInstalled: cpu.exists,
    gpuCompatible: gpu.exists ? gpu.compatible : undefined,
    cpuCompatible: cpu.exists ? cpu.compatible : undefined,
    missing,
    paths: p,
    canUninstall: baseAbs.startsWith(root),
  };
}

export function configureEngine(userDir: string, id: EngineId, patch: EnginePatch): void {
  const file = path.join(userDir, 'engines.json');
  const doc = readOverrides(userDir);
  const cur: EnginePatch = { ...(doc[id] || {}) };
  const prevVariant = cur.variant;
  const allowed: (keyof EnginePatch)[] = ['src', 'models', 'python', 'venv', 'variant', 'device', 'qwen_emo', 'env_kind', 'gpt_weights', 'sovits_weights', 'lora_weights'];
  for (const key of allowed) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (v === undefined || v === null || String(v).trim() === '') delete cur[key];
    else cur[key] = String(v).trim();
  }
  if (cur.env_kind && cur.env_kind !== 'gpu' && cur.env_kind !== 'cpu') delete cur.env_kind;
  if (id === 'gsv5' && 'variant' in patch && patch.variant && patch.variant !== prevVariant) {
    if (!('gpt_weights' in patch)) delete cur.gpt_weights;
    if (!('sovits_weights' in patch)) delete cur.sovits_weights;
  }
  const provider = providerById(id);
  const variants = provider ? providerVariants(provider) : [];
  if (cur.variant && variants.length && !variants.includes(cur.variant)) delete cur.variant;
  if (Object.keys(cur).length) doc[id] = cur;
  else delete doc[id];
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
}

export function uninstallEngine(userDir: string, id: EngineId): { ok: boolean; message: string } {
  const p = resolveEnginePaths(userDir, id);
  if (!fs.existsSync(p.base)) return { ok: false, message: '该引擎尚未安装到应用数据目录' };
  const root = path.resolve(enginesRoot(userDir)) + path.sep;
  if (!path.resolve(p.base).startsWith(root)) return { ok: false, message: '拒绝删除应用数据目录之外的路径' };
  try {
    fs.rmSync(p.base, { recursive: true, force: true });
  } catch (e) {
    return { ok: false, message: `卸载失败（可能正在被推理进程占用，请先切换到其他引擎或重启应用）：${(e as Error).message}` };
  }
  return { ok: true, message: '引擎文件已卸载' };
}

export function uninstallEngineEnv(userDir: string, id: EngineId, kind: EngineEnvKind): { ok: boolean; message: string } {
  const p = resolveEnginePaths(userDir, id);
  const base = path.resolve(p.base);
  const root = path.resolve(enginesRoot(userDir)) + path.sep;
  if (!base.startsWith(root)) return { ok: false, message: '拒绝删除应用数据目录之外的路径' };
  const targets = [canonicalEnvDir(base, kind)];
  const legacy = path.join(base, 'env');
  if (fs.existsSync(legacy)) {
    const meta = readEnvMeta(legacy);
    if (meta?.kind === kind) targets.push(legacy);
  }
  let removed = false;
  try {
    for (const dir of targets) {
      const abs = path.resolve(dir);
      if (!abs.startsWith(base + path.sep) || !fs.existsSync(abs)) continue;
      fs.rmSync(abs, { recursive: true, force: true });
      removed = true;
    }
  } catch (e) {
    return { ok: false, message: `卸载失败（可能正在被推理进程占用，请先切换到其他引擎）：${(e as Error).message}` };
  }
  if (!removed) return { ok: false, message: '该运行环境尚未安装' };
  const ov = readOverrides(userDir)[id];
  if (ov?.env_kind === kind) configureEngine(userDir, id, { env_kind: '' });
  return { ok: true, message: '运行环境已卸载' };
}

// ---- install pipeline -------------------------------------------------------

type Emit = (p: DlProgress) => void;
type JobSetter = (job: JobHandle | null) => void;
type DownloadIO = { emit: Emit; attach?: (dl: RepoDownloader | null) => void };

function progress(
  emit: Emit, job: string, phase: DlProgress['phase'], percent: number,
  message: string, extra?: Partial<DlProgress>,
): void {
  emit({
    job, phase, percent, doneBytes: 0, totalBytes: 0, speed: 0, etaSec: 0,
    file: '', fileIndex: 0, fileCount: 0, message, ...extra,
  });
}

function stepProgress(emit: Emit, job: string, prefix: string): (p: DlProgress) => void {
  return (p) => {
    if (p.phase === 'done') return;
    emit({ ...p, message: p.message ? `${prefix} · ${p.message}` : prefix });
  };
}

async function runDownload(
  spec: ConstructorParameters<typeof RepoDownloader>[0],
  prefix: string,
  io: DownloadIO,
): Promise<{ ok: boolean; message: string }> {
  const dl = new RepoDownloader(spec, stepProgress(io.emit, spec.job, prefix));
  io.attach?.(dl);
  try {
    const r = await dl.run();
    return { ok: r.ok, message: r.message };
  } finally {
    io.attach?.(null);
  }
}

function replaceDir(newDir: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const parent = path.dirname(dest);
  const baseName = path.basename(dest) + '.old-';
  try {
    for (const name of fs.readdirSync(parent)) {
      if (name.startsWith(baseName)) {
        try { fs.rmSync(path.join(parent, name), { recursive: true, force: true }); } catch { /* still in use */ }
      }
    }
  } catch { /* ignore */ }
  if (fs.existsSync(dest)) {
    const old = `${dest}.old-${Date.now()}`;
    try {
      fs.renameSync(dest, old);
    } catch {
      throw new Error('旧目录正在使用中，请先停止引擎或切换本地引擎后重试');
    }
    try {
      fs.renameSync(newDir, dest);
    } catch {
      fs.cpSync(newDir, dest, { recursive: true });
      fs.rmSync(newDir, { recursive: true, force: true });
    }
    try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* cleaned on next replace */ }
  } else {
    try {
      fs.renameSync(newDir, dest);
    } catch {
      fs.cpSync(newDir, dest, { recursive: true });
      fs.rmSync(newDir, { recursive: true, force: true });
    }
  }
}

/** Remove download/extract temp files for an engine without touching src/models. */
export function cleanEngineTemp(userDir: string, id: EngineId): void {
  const p = resolveEnginePaths(userDir, id);
  try {
    for (const name of fs.readdirSync(p.base)) {
      if (name === '.downloads' || name.startsWith('.extract') || name === '.src-extract' || name === '.env-extract') {
        try { fs.rmSync(path.join(p.base, name), { recursive: true, force: true }); } catch { /* best-effort */ }
      }
    }
  } catch { /* base missing */ }
}

function validateEngineArchive(stage: string, id: EngineId): void {
  const provider = providerById(id);
  const req = provider?.requirements || {};
  const need = (rel: string): void => {
    if (!fs.existsSync(path.join(stage, rel))) throw new Error(`模型包结构不正确（缺少 ${rel}）`);
  };
  for (const rel of (req.source || []) as string[]) need('src/' + rel);
  const modelBase = provider?.model_layout === 'separate' ? 'models' : 'src';
  for (const rel of (req.models || []) as string[]) need(modelBase + '/' + rel);
  const variantModels = (req.variant_models || {}) as Record<string, string[]>;
  for (const files of Object.values(variantModels)) {
    for (const rel of files || []) need(modelBase + '/' + rel);
  }
}

export async function installEngine(
  userDir: string,
  id: EngineId,
  _opts: { variant?: string } | undefined,
  ctx: { emit: Emit; setJob: JobSetter },
): Promise<{ ok: boolean; message: string; dir?: string }> {
  const meta = ENGINE_META[id];
  const p = resolveEnginePaths(userDir, id);
  const job = `engine-${id}`;
  const base = path.join(enginesRoot(userDir), id);
  const archiveName = engineArchive(id);
  if (!archiveName) return { ok: false, message: '未知的本地引擎' };
  const dlDir = path.join(base, '.downloads');
  const archive = path.join(dlDir, archiveName);
  const stage = path.join(base, '.extract');
  fs.mkdirSync(base, { recursive: true });

  let currentDl: RepoDownloader | null = null;
  let abort: AbortController | null = null;
  let running = true;
  let cancelled = false;
  const handle: JobHandle = {
    get isRunning() { return running; },
    pause() { currentDl?.pause(); },
    cancel() { cancelled = true; currentDl?.cancel(); abort?.abort(); },
  };
  ctx.setJob(handle);
  progress(ctx.emit, job, 'listing', 0, `准备下载 ${meta.name} 模型包`);
  try {
    fs.rmSync(stage, { recursive: true, force: true });
    const r = await runDownload({
      job, kind: 'models', repo: ENGINE_REPO, revision: 'master',
      dest: dlDir, only: [archiveName],
    }, `${meta.name} 模型包`, { emit: ctx.emit, attach: (dl) => { currentDl = dl; } });
    if (!r.ok) {
      if (r.message === '已取消') {
        cleanEngineTemp(userDir, id);
        return { ok: false, message: '已取消' };
      }
      progress(ctx.emit, job, r.message === '已暂停' ? 'paused' : 'error', 0, r.message);
      return { ok: false, message: r.message };
    }
    if (cancelled) {
      cleanEngineTemp(userDir, id);
      return { ok: false, message: '已取消' };
    }
    if (!fs.existsSync(archive)) throw new Error(`缺少模型包 ${archiveName}`);
    abort = new AbortController();
    progress(ctx.emit, job, 'extract', 0, `${meta.name} 模型包 · 正在解压`);
    const code = await extractArchive(archive, stage, (pct) => {
      progress(ctx.emit, job, 'extract', pct, `${meta.name} 模型包 · 正在解压`);
    }, abort.signal);
    if (cancelled || abort.signal.aborted) {
      fs.rmSync(stage, { recursive: true, force: true });
      cleanEngineTemp(userDir, id);
      progress(ctx.emit, job, 'error', 0, '已取消');
      return { ok: false, message: '已取消' };
    }
    if (code !== 0) throw new Error(`模型包解压失败（exit ${code}）`);
    validateEngineArchive(stage, id);
    progress(ctx.emit, job, 'extract', 99, `${meta.name} 正在写入文件`);
    const provider = providerById(id);
    replaceDir(path.join(stage, 'src'), p.src);
    if (provider?.model_layout === 'separate') {
      replaceDir(path.join(stage, 'models'), p.models);
    } else if (path.resolve(p.models) !== path.resolve(p.src)) {
      const req = provider?.requirements || {};
      const variantModels = (req.variant_models || {}) as Record<string, string[]>;
      const rels = [
        ...(req.models || []),
        ...Object.values(variantModels).flat(),
      ] as string[];
      for (const rel of rels) {
        const from = path.join(stage, 'src', rel);
        const to = path.join(p.models, rel);
        if (!fs.existsSync(from)) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      }
    }
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(dlDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(base, '.cosyvoice-engine.json'), JSON.stringify({
      id, installed_at: Date.now(), variant: p.variant,
      source: {
        repo: ENGINE_REPO, archive: archiveName,
        upstream: provider?.assets?.model?.upstream || null,
      },
    }, null, 2));
    progress(ctx.emit, job, 'done', 100, `${meta.name} 模型文件安装完成`);
    return { ok: true, message: `${meta.name} 模型文件已安装`, dir: base };
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    if (cancelled) {
      cleanEngineTemp(userDir, id);
      return { ok: false, message: '已取消' };
    }
    const msg = (e as Error).message;
    progress(ctx.emit, job, 'error', 0, msg);
    return { ok: false, message: `安装失败：${msg}` };
  } finally {
    running = false;
    ctx.setJob(null);
  }
}

// ---- Python runtime environment -------------------------------------------

function validateEngineEnv(stage: string, id: EngineId, kind: EngineEnvKind): void {
  if (!fileExists(path.join(stage, 'python', 'python.exe'))) {
    throw new Error('运行环境包结构不正确（缺少 python/python.exe）');
  }
  const meta = readEnvMeta(stage);
  if (!meta) throw new Error('运行环境包结构不正确（缺少 env-meta.json）');
  if (meta.engine !== id) throw new Error(`运行环境包所属引擎不匹配（${meta.engine || '未知'}）`);
  if (meta.kind !== kind) throw new Error(`运行环境包类型不匹配（${meta.kind || '未知'}）`);
  if (Number(meta.env_version) < ENGINE_ENV_VERSION) throw new Error('运行环境包版本过旧，请重新下载');
  if (meta.platform && meta.platform !== 'win-x64') throw new Error('运行环境包平台不匹配（仅支持 Windows x64）');
}

export async function installEngineEnv(
  userDir: string,
  id: EngineId,
  opts: { kind?: EngineEnvKind } | undefined,
  ctx: { emit: Emit; setJob: JobSetter },
): Promise<{ ok: boolean; message: string }> {
  const kind = opts?.kind;
  if (kind !== 'gpu' && kind !== 'cpu') return { ok: false, message: '未知的运行环境类型' };
  const meta = ENGINE_META[id];
  const job = `engine-${id}`;
  const base = path.join(enginesRoot(userDir), id);
  const archiveName = engineEnvArchive(id, kind);
  if (!archiveName) return { ok: false, message: '未知的运行环境类型' };
  const dlDir = path.join(base, '.downloads');
  const archive = path.join(dlDir, archiveName);
  const stage = path.join(base, '.env-extract');
  const dest = canonicalEnvDir(base, kind);
  const label = `${meta.name} ${kind === 'gpu' ? 'GPU' : 'CPU'} 运行环境`;
  fs.mkdirSync(base, { recursive: true });

  let currentDl: RepoDownloader | null = null;
  let abort: AbortController | null = null;
  let running = true;
  let cancelled = false;
  const handle: JobHandle = {
    get isRunning() { return running; },
    pause() { currentDl?.pause(); },
    cancel() { cancelled = true; currentDl?.cancel(); abort?.abort(); },
  };
  ctx.setJob(handle);
  progress(ctx.emit, job, 'listing', 0, `准备下载 ${label}`);
  try {
    fs.rmSync(stage, { recursive: true, force: true });
    const r = await runDownload({
      job, kind: 'models', repo: ENGINE_REPO, revision: 'master',
      dest: dlDir, only: [archiveName],
    }, label, { emit: ctx.emit, attach: (dl) => { currentDl = dl; } });
    if (!r.ok) {
      if (r.message === '已取消') {
        cleanEngineTemp(userDir, id);
        return { ok: false, message: '已取消' };
      }
      progress(ctx.emit, job, r.message === '已暂停' ? 'paused' : 'error', 0, r.message);
      return { ok: false, message: r.message };
    }
    if (cancelled) {
      cleanEngineTemp(userDir, id);
      return { ok: false, message: '已取消' };
    }
    if (!fs.existsSync(archive)) throw new Error(`缺少运行环境包 ${archiveName}`);
    abort = new AbortController();
    progress(ctx.emit, job, 'extract', 0, `${label} · 正在解压`);
    const code = await extractArchive(archive, stage, (pct) => {
      progress(ctx.emit, job, 'extract', pct, `${label} · 正在解压`);
    }, abort.signal);
    if (cancelled || abort.signal.aborted) {
      fs.rmSync(stage, { recursive: true, force: true });
      cleanEngineTemp(userDir, id);
      progress(ctx.emit, job, 'error', 0, '已取消');
      return { ok: false, message: '已取消' };
    }
    if (code !== 0) throw new Error(`运行环境解压失败（exit ${code}）`);
    const src = collapseSingleRoot(stage);
    validateEngineEnv(src, id, kind);
    progress(ctx.emit, job, 'extract', 99, `${meta.name} 正在写入运行环境`);
    replaceDir(src, dest);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(dlDir, { recursive: true, force: true });
    try {
      fs.writeFileSync(path.join(base, '.cosyvoice-engine-env.json'), JSON.stringify({
        id, kind, archive: archiveName, env_version: ENGINE_ENV_VERSION, installed_at: Date.now(),
      }, null, 2));
    } catch { /* non-critical */ }
    progress(ctx.emit, job, 'done', 100, `${meta.name} 运行环境安装完成`);
    return { ok: true, message: `${meta.name} 运行环境已安装` };
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    if (cancelled) {
      cleanEngineTemp(userDir, id);
      return { ok: false, message: '已取消' };
    }
    const msg = (e as Error).message;
    progress(ctx.emit, job, 'error', 0, msg);
    return { ok: false, message: `安装失败：${msg}` };
  } finally {
    running = false;
    ctx.setJob(null);
  }
}
