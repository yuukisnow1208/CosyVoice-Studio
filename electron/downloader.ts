// ModelScope in-app downloader.
//
// Why this exists: the installer used to be a 91 MB shell and users had to
// fetch a 9 GB .7z by hand and pick it through a file dialog. That is the worst
// part of a first run, so models are now pulled straight from ModelScope with
// byte-level progress, pause/resume and a per-file SHA-256 check.
//
// Facts this module relies on (verified against the live API):
//   * `GET /api/v1/{models|datasets}/{repo}/repo/files?Revision=&Root=` is public,
//     no auth, and returns Size + Sha256 for every blob, LFS included.
//   * `GET /{models|datasets}/{repo}/resolve/{rev}/{path}` answers Range requests
//     (206 + Content-Range), but 302s to a signed CDN URL whose auth_key expires,
//     so a stale link has to be re-resolved instead of retried as-is.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as https from 'node:https';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { URL } from 'node:url';

export type RepoKind = 'models' | 'datasets';
export type ModelVariant = 'lite' | 'full' | 'ov';
export type FileSource = 'modelscope' | 'hf';

export type RemoteFile = { path: string; size: number; sha256: string; url?: string };
export type UrlFile = { path: string; url: string; size?: number; sha256?: string };

export type DlPhase = 'listing' | 'download' | 'verify' | 'extract' | 'done' | 'error' | 'paused';

export type DlProgress = {
  job: string;
  phase: DlPhase;
  percent: number;
  doneBytes: number;
  totalBytes: number;
  /** bytes/second over the last few seconds */
  speed: number;
  etaSec: number;
  file: string;
  fileIndex: number;
  fileCount: number;
  message?: string;
};

/** Anything the main process can pause or cancel as the active download job. */
export interface JobHandle {
  readonly isRunning: boolean;
  pause(): void;
  cancel(): void;
}

const UA = 'CosyVoiceStudio/1.0 (+https://github.com/yuukisnow1208)';
const API = 'https://modelscope.cn/api/v1';
const RESOLVE = 'https://modelscope.cn';
const HF = process.env.COSYVOICE_HF_ENDPOINT || 'https://hf-mirror.com';
const MAX_REDIRECTS = 6;

// Inference only ever reads these. Everything else in the repo is a variant we
// do not need: llm.pt is the base LM (build_model prefers llm.rl.pt), the
// batch tokenizer is for batch jobs, and the fp32 ONNX flow is the export path.
// Kept as an explicit allow-list so a repo reshuffle cannot silently bloat the
// download: unknown files are excluded from 'lite' but included in 'full'.
const LITE_FILES = [
  'cosyvoice3.yaml',
  'configuration.json',
  'campplus.onnx',
  'speech_tokenizer_v3.onnx',
  'llm.rl.pt',
  'flow.pt',
  'hift.pt',
];
const LITE_DIRS = ['CosyVoice-BlankEN'];

// The OpenVINO drop is its own repo with its own layout: 10 IR graph files plus
// the tokenizer, config and the Qwen tokenizer folder. It also carries a stray
// upload directory and a README, so this is an allow-list rather than "all".
const OV_FILES = [
  'cosyvoice3.yaml',
  'configuration.json',
  'campplus.onnx',
  'speech_tokenizer_v3.onnx',
  'openvino_model.xml', 'openvino_model.bin',
  'openvino_text_embeddings_model.xml', 'openvino_text_embeddings_model.bin',
  'openvino_speech_embeddings_model.xml', 'openvino_speech_embeddings_model.bin',
  'openvino_flow_embeddings_model.xml', 'openvino_flow_embeddings_model.bin',
  'openvino_flow_estimator_model.xml', 'openvino_flow_estimator_model.bin',
  'openvino_hift_model.xml', 'openvino_hift_model.bin',
];
const OV_DIRS = ['CosyVoice-BlankEN'];

export function pickFiles(files: RemoteFile[], variant: ModelVariant): RemoteFile[] {
  if (variant === 'full') return files;
  if (variant === 'ov') {
    return files.filter(
      (f) => OV_FILES.includes(f.path) || OV_DIRS.some((d) => f.path.startsWith(d + '/')),
    );
  }
  return files.filter(
    (f) => LITE_FILES.includes(f.path) || LITE_DIRS.some((d) => f.path.startsWith(d + '/')),
  );
}

export function variantBytes(files: RemoteFile[]): { lite: number; full: number; ov: number } {
  const sum = (list: RemoteFile[]) => list.reduce((a, f) => a + f.size, 0);
  return { lite: sum(pickFiles(files, 'lite')), full: sum(files), ov: sum(pickFiles(files, 'ov')) };
}

function getJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        getJson(new URL(res.headers.location, url).toString()).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`清单请求失败 HTTP ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (e) {
          reject(new Error('清单返回的不是 JSON'));
        }
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('清单请求超时')));
    req.on('error', reject);
  });
}

/**
 * Fetch a small JSON file straight through the resolve endpoint (no listing,
 * no checksum bookkeeping) — used for the app-update manifest `latest.json`.
 */
export async function fetchRepoJson(kind: RepoKind, repo: string, file: string, revision = 'master'): Promise<any> {
  const url =
    `${RESOLVE}/${kind}/${repo}/resolve/` +
    `${encodeURIComponent(revision)}/` +
    file.split('/').map(encodeURIComponent).join('/');
  return getJson(url);
}

/** Recursively list blobs of a repo folder (trees are walked, not returned). */export async function listRepo(
  kind: RepoKind,
  repo: string,
  revision = 'master',
  root = '',
): Promise<RemoteFile[]> {
  const url =
    `${API}/${kind}/${repo}/repo/files?Revision=${encodeURIComponent(revision)}` +
    `&Root=${encodeURIComponent(root)}`;
  const json = await getJson(url);
  const entries = json?.Data?.Files;
  if (!Array.isArray(entries)) throw new Error('无法解析模型仓库文件清单');
  const out: RemoteFile[] = [];
  for (const e of entries) {
    const p: string = e.Path || e.Name;
    if (!p || p.startsWith('.')) continue;
    if (e.Type === 'tree') {
      const sub = await listRepo(kind, repo, revision, p);
      out.push(...sub);
    } else if (e.Type === 'blob') {
      out.push({
        path: p,
        size: Number(e.Size) || 0,
        sha256: String(e.Sha256 || ''),
        url: `${RESOLVE}/${kind}/${repo}/resolve/${encodeURIComponent(revision)}/` +
          p.split('/').map(encodeURIComponent).join('/'),
      });
    }
  }
  return out;
}

/** Recursively list a HuggingFace-compatible repo through hf-mirror. */
export async function listHfRepo(repo: string, revision = 'main'): Promise<RemoteFile[]> {
  const url = `${HF}/api/models/${repo}/tree/${encodeURIComponent(revision)}?recursive=true`;
  const json = await getJson(url);
  if (!Array.isArray(json)) throw new Error('无法解析 HuggingFace 仓库文件清单');
  const out: RemoteFile[] = [];
  for (const e of json) {
    if (e?.type !== 'file') continue;
    const p = String(e.path || '');
    if (!p || p.startsWith('.')) continue;
    const lfs = e.lfs && typeof e.lfs === 'object' ? e.lfs : null;
    const lfsOid = lfs?.oid ? String(lfs.oid) : '';
    out.push({
      path: p,
      size: Number(lfs?.size ?? e.size) || 0,
      sha256: /^[a-f0-9]{64}$/i.test(lfsOid) ? lfsOid : '',
      url: `${HF}/${repo}/resolve/${encodeURIComponent(revision)}/` +
        p.split('/').map(encodeURIComponent).join('/'),
    });
  }
  return out;
}

/** Best-effort Content-Length lookup for direct URLs (codeload may omit it). */
function probeSize(url: string): Promise<{ size: number; sha256: string }> {
  return new Promise((resolve) => {
    const req = https.request(url, { method: 'HEAD', headers: { 'User-Agent': UA } }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (res.headers.location) {
          probeSize(new URL(res.headers.location, url).toString()).then(resolve);
          return;
        }
      }
      res.resume();
      const len = Number(res.headers['content-length'] || 0);
      resolve({ size: Number.isFinite(len) && len > 0 ? len : 0, sha256: '' });
    });
    req.setTimeout(12000, () => { req.destroy(); resolve({ size: 0, sha256: '' }); });
    req.on('error', () => resolve({ size: 0, sha256: '' }));
    req.end();
  });
}

type Opened = { res: http.IncomingMessage; url: string; req: http.ClientRequest };

/** GET with redirect following, manual so the final signed URL can be re-resolved. */
function open(
  url: string,
  headers: Record<string, string>,
  redirects = 0,
  onRequest?: (req: http.ClientRequest) => void,
): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': UA, ...headers } }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (redirects >= MAX_REDIRECTS) {
          reject(new Error('重定向次数过多'));
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        open(next, headers, redirects + 1, onRequest).then(resolve, reject);
        return;
      }
      resolve({ res, url, req });
    });
    onRequest?.(req);
    req.setTimeout(45000, () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
  });
}

function sha256File(file: string, stop?: () => Error | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file, { highWaterMark: 1 << 22 });
    let stopped = false;
    s.on('data', (c) => {
      if (stopped) return;
      const err = stop?.();
      if (err) {
        stopped = true;
        s.destroy();
        reject(err);
        return;
      }
      h.update(c);
    });
    s.on('error', (e) => { if (!stopped) reject(e); });
    s.on('end', () => { if (!stopped) resolve(h.digest('hex')); });
  });
}

export type JobSpec = {
  /** stable id: 'models' | 'env-gpu' ... */
  job: string;
  source?: FileSource;
  kind?: RepoKind;
  repo?: string;
  revision?: string;
  /** final folder on disk; files are written under it with their repo paths */
  dest: string;
  variant?: ModelVariant;
  /** optional: only these repo paths (used for env archives) */
  only?: string[];
  /** optional: custom repo path filter */
  match?: (remotePath: string) => boolean;
  /** optional: explicit URL downloads instead of a repo listing */
  files?: UrlFile[];
  /** optional: remap a remote path to a different relative destination */
  destFor?: (remotePath: string) => string;
};

export class RepoDownloader implements JobHandle {
  private spec: JobSpec;
  private onProgress: (p: DlProgress) => void;
  private paused = false;
  private cancelled = false;
  private active: import('node:http').ClientRequest | null = null;
  private activeRes: http.IncomingMessage | null = null;
  private activeWs: fs.WriteStream | null = null;
  private running = false;
  private doneBytes = 0;
  private baseBytes = 0;
  private totalBytes = 0;
  private fileIndex = 0;
  private fileCount = 0;
  private currentFile = '';
  private transfer: { t: number; n: number }[] = [];
  private lastEmitAt = 0;
  private lastDataAt = 0;
  private streaming = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private files: RemoteFile[] = [];

  constructor(spec: JobSpec, onProgress: (p: DlProgress) => void) {
    this.spec = spec;
    this.onProgress = onProgress;
  }

  get isRunning(): boolean {
    return this.running;
  }

  pause(): void {
    if (!this.running) return;
    this.paused = true;
    this.abortActive();
    this.emit('paused', '已暂停');
  }

  cancel(): void {
    if (!this.running) return;
    this.cancelled = true;
    this.paused = false;
    this.abortActive();
  }

  private abortActive(): void {
    const err = this.stopError() || new Error('aborted');
    this.activeRes?.destroy(err);
    this.active?.destroy(err);
    this.activeWs?.destroy();
  }

  private stopError = (): Error | null => (
    this.cancelled ? new Error('cancelled') : this.paused ? new Error('paused') : null
  );

  /** Count only bytes that arrived from the network in the last few seconds, so
   *  resumed partials and retry bookkeeping never show up as transfer speed. */
  private recordTransfer(n: number): void {
    const now = Date.now();
    this.transfer.push({ t: now, n });
    while (this.transfer.length && now - this.transfer[0].t > 5000) this.transfer.shift();
  }

  private currentSpeed(now: number): number {
    while (this.transfer.length && now - this.transfer[0].t > 5000) this.transfer.shift();
    if (!this.transfer.length) return 0;
    const span = (now - this.transfer[0].t) / 1000;
    if (span < 0.5) return 0;
    let bytes = 0;
    for (const s of this.transfer) bytes += s.n;
    return bytes / span;
  }

  private maybeEmitDownload(): void {
    if (Date.now() - this.lastEmitAt < 120) return;
    this.emit('download');
  }

  private tick(): void {
    if (!this.running || this.paused || this.cancelled || !this.streaming) return;
    const now = Date.now();
    if (now - this.lastDataAt < 1200 || now - this.lastEmitAt < 900) return;
    this.emit('download');
  }

  private emit(phase: DlPhase, message?: string, percent?: number): void {
    const now = Date.now();
    this.lastEmitAt = now;
    const speed = phase === 'download' ? this.currentSpeed(now) : 0;
    const remaining = Math.max(0, this.totalBytes - this.doneBytes);
    this.onProgress({
      job: this.spec.job,
      phase,
      percent:
        percent !== undefined
          ? percent
          : this.totalBytes > 0
            ? Math.min(100, (this.doneBytes / this.totalBytes) * 100)
            : 0,
      doneBytes: this.doneBytes,
      totalBytes: this.totalBytes,
      speed,
      etaSec: speed > 0 ? remaining / speed : 0,
      file: this.currentFile,
      fileIndex: this.fileIndex,
      fileCount: this.fileCount,
      message,
    });
  }

  /** Download one file to `<dest>/<relPath>`, resuming from a `.part` sibling. */
  private async fetchFile(file: RemoteFile, relPath: string): Promise<void> {
    const target = path.join(this.spec.dest, relPath);
    const part = target + '.part';
    fs.mkdirSync(path.dirname(target), { recursive: true });

    // already complete and verified? skip entirely
    if (file.size > 0 && fs.existsSync(target) && fs.statSync(target).size === file.size) {
      if (!file.sha256 || (await sha256File(target, this.stopError)) === file.sha256) {
        this.baseBytes += file.size;
        this.doneBytes = this.baseBytes;
        this.emit('download');
        return;
      }
    }

    let start = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (file.size > 0 && start > file.size) {
      fs.rmSync(part, { force: true });
      start = 0;
    }
    this.doneBytes = this.baseBytes + start;

    let attempt = 0;
    for (;;) {
      if (this.cancelled) throw new Error('cancelled');
      if (this.paused) throw new Error('paused');
      try {
        await this.streamOnce(file, part, start);
        break;
      } catch (e) {
        if (this.cancelled) throw new Error('cancelled');
        if (this.paused) throw new Error('paused');
        const msg = (e as Error).message;
        if (msg === 'cancelled' || msg === 'paused') throw e;
        attempt += 1;
        if (attempt > 3) throw e;
        // re-read what actually landed; a CDN hiccup usually kept most of it
        start = fs.existsSync(part) ? fs.statSync(part).size : 0;
        if (file.size > 0 && start > file.size) {
          fs.rmSync(part, { force: true });
          start = 0;
        }
        this.doneBytes = this.baseBytes + start;
        this.transfer = [];
        await new Promise((r) => setTimeout(r, 1200 * attempt));
      }
    }

    // verify before renaming so a bad download never looks installed
    const size = fs.statSync(part).size;
    if (file.size > 0 && size !== file.size) throw new Error(`${file.path} 大小不符（${size}/${file.size}）`);
    if (file.sha256) {
      this.emit('verify', `校验 ${path.basename(file.path)}`);
      const got = await sha256File(part, this.stopError);
      if (got !== file.sha256) {
        fs.rmSync(part, { force: true });
        throw new Error(`${file.path} 校验失败（SHA-256 不匹配）`);
      }
    }
    const stopped = this.stopError();
    if (stopped) throw stopped;
    fs.rmSync(target, { force: true });
    fs.renameSync(part, target);
    this.baseBytes += size;
    this.doneBytes = this.baseBytes;
  }

  private streamOnce(file: RemoteFile, part: string, start: number): Promise<void> {
    const resolveUrl = file.url ||
      `${RESOLVE}/${this.spec.kind || 'models'}/${this.spec.repo}/resolve/` +
      `${encodeURIComponent(this.spec.revision || 'master')}/` +
      file.path.split('/').map(encodeURIComponent).join('/');

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error): void => {
        if (settled) return;
        settled = true;
        this.streaming = false;
        this.activeRes?.destroy();
        this.activeWs?.destroy();
        this.active = null;
        this.activeRes = null;
        this.activeWs = null;
        reject(err);
      };
      const done = (): void => {
        if (settled) return;
        settled = true;
        this.streaming = false;
        this.active = null;
        this.activeRes = null;
        this.activeWs = null;
        this.emit('download');
        resolve();
      };
      open(resolveUrl, start > 0 ? { Range: `bytes=${start}-` } : {}, 0, (req) => {
        this.active = req;
      }).then(({ res, req }) => {
        if (settled) {
          req.destroy();
          res.resume();
          return;
        }
        const stopped = this.stopError();
        if (stopped) {
          req.destroy();
          res.resume();
          fail(stopped);
          return;
        }
        const code = res.statusCode || 0;
        if (code !== 200 && code !== 206) {
          res.resume();
          fail(new Error(`下载失败 HTTP ${code}`));
          return;
        }
        // server ignored Range → restart this file from zero
        let offset = start;
        if (code === 200 && start > 0) {
          this.doneBytes = this.baseBytes;
          this.transfer = [];
          offset = 0;
        }
        this.active = req;
        this.activeRes = res;
        this.streaming = true;
        this.lastDataAt = Date.now();
        const ws = fs.createWriteStream(part, { flags: offset > 0 ? 'a' : 'w' });
        this.activeWs = ws;
        req.on('error', (e) => fail(this.stopError() || e));
        res.on('data', (c: Buffer) => {
          if (settled) return;
          const pause = this.stopError();
          if (pause) { fail(pause); return; }
          this.doneBytes += c.length;
          this.lastDataAt = Date.now();
          this.recordTransfer(c.length);
          this.maybeEmitDownload();
        });
        res.on('error', (e) => fail(this.stopError() || e));
        res.on('aborted', () => fail(this.stopError() || new Error('连接中断')));
        res.on('close', () => {
          if (!res.complete) fail(this.stopError() || new Error('连接中断'));
        });
        ws.on('error', (e) => fail(e));
        ws.on('close', () => {
          if (!settled) fail(this.stopError() || new Error('连接中断'));
        });
        ws.on('finish', done);
        res.pipe(ws);
      }, fail);
    });
  }

  async run(): Promise<{ ok: boolean; message: string; dir?: string }> {
    if (this.running) return { ok: false, message: '已有下载任务在进行' };
    this.running = true;
    this.paused = false;
    this.cancelled = false;
    this.doneBytes = 0;
    this.baseBytes = 0;
    this.totalBytes = 0;
    this.transfer = [];
    this.lastEmitAt = 0;
    this.streaming = false;
    this.tickTimer = setInterval(() => this.tick(), 1000);
    try {
      this.emit('listing', '正在获取文件清单');
      let files: RemoteFile[];
      if (this.spec.files?.length) {
        files = [];
        for (const f of this.spec.files) {
          let size = Number(f.size) || 0;
          if (!size) {
            const probed = await probeSize(f.url);
            size = probed.size;
          }
          files.push({ path: f.path, size, sha256: f.sha256 || '', url: f.url });
        }
      } else {
        const source = this.spec.source || 'modelscope';
        const all = source === 'hf'
          ? await listHfRepo(this.spec.repo!, this.spec.revision || 'main')
          : await listRepo(this.spec.kind || 'models', this.spec.repo!, this.spec.revision);
        if (this.spec.only) files = all.filter((f) => this.spec.only!.includes(f.path));
        else if (this.spec.match) files = all.filter((f) => this.spec.match!(f.path));
        else files = pickFiles(all, this.spec.variant || 'full');
      }
      if (!files.length) throw new Error('清单为空，仓库地址可能不对');
      this.files = files;
      this.fileCount = files.length;
      this.totalBytes = files.reduce((a, f) => a + f.size, 0);
      fs.mkdirSync(this.spec.dest, { recursive: true });
      this.emit('download', `共 ${files.length} 个文件`);

      for (let i = 0; i < files.length; i += 1) {
        this.fileIndex = i + 1;
        this.currentFile = files[i].path;
        const rel = this.spec.destFor ? this.spec.destFor(files[i].path) : files[i].path;
        const resolved = path.resolve(this.spec.dest, rel);
        const root = path.resolve(this.spec.dest) + path.sep;
        if (!resolved.startsWith(root)) throw new Error(`非法的目标路径：${rel}`);
        await this.fetchFile(files[i], rel);
      }
      const stopped = this.stopError();
      if (stopped) throw stopped;

      const meta = {
        repo: this.spec.repo || '',
        revision: this.spec.revision || 'master',
        variant: this.spec.variant || 'full',
        files: files.length,
        bytes: this.totalBytes,
        finished_at: Date.now(),
      };
      fs.writeFileSync(path.join(this.spec.dest, '.cosyvoice-download.json'), JSON.stringify(meta, null, 2));
      this.emit('done', '下载完成');
      return { ok: true, message: '下载完成', dir: this.spec.dest };
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === 'paused') return { ok: false, message: '已暂停', dir: this.spec.dest };
      if (msg === 'cancelled') {
        this.active = null;
        this.activeRes = null;
        this.activeWs = null;
        await new Promise((r) => setTimeout(r, 120));
        try { cleanPartials(this.spec.dest); } catch { /* best-effort */ }
        this.emit('error', '已取消');
        return { ok: false, message: '已取消' };
      }
      this.emit('error', msg);
      return { ok: false, message: msg, dir: this.spec.dest };
    } finally {
      if (this.tickTimer) {
        clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
      this.streaming = false;
      this.active = null;
      this.activeRes = null;
      this.activeWs = null;
      this.running = false;
    }
  }
}

/** Remove partial downloads so a cancelled job does not leave 9 GB behind. */
export function cleanPartials(dest: string): number {
  let removed = 0;
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.part')) {
        fs.rmSync(p, { force: true });
        removed += 1;
      }
    }
  };
  walk(dest);
  return removed;
}
