// On-disk project storage. Everything the renderer sends is untrusted: IDs are
// validated, audio paths are derived from take IDs, and no caller-supplied path
// ever reaches the filesystem.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_OUTPUT_SAMPLE_RATE,
  PROJECT_ID_RE,
  PROJECT_LIMITS,
  PROJECT_SCHEMA_VERSION,
  ProjectError,
  createEmptyProject,
  findSegment,
  markRunningInterrupted,
  normalizeProject,
  projectSchemaVersion,
  sanitizePartialSnapshot,
  sanitizeSnapshot,
  summarizeProject,
  takeAudioFile,
  type ProjectFile,
  type ProjectSentenceStamp,
  type ProjectSnapshot,
  type ProjectSummary,
  type ProjectTakeFile,
} from './projectModel';

export interface WriteTakeInput {
  takeId: string;
  audio: Uint8Array;
  timeline?: ProjectSentenceStamp[];
  sourceHash?: string;
  ignoredTags?: string[];
  snapshot: unknown;
}

export interface WriteTakeResult {
  project: ProjectFile;
  take: ProjectTakeFile;
}

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bits: number;
  frames: number;
  durationMs: number;
}

export function wavInfo(buf: Buffer): WavInfo {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new ProjectError('音频不是有效的 WAV 文件', 'bad_audio');
  }
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  let dataOff = -1;
  let dataLen = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      dataOff = body;
      dataLen = Math.min(size, buf.length - body);
      break;
    }
    off = body + size + (size % 2);
  }
  if (!fmt) throw new ProjectError('音频缺少格式信息', 'bad_audio');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new ProjectError('音频必须是 16 位 PCM WAV', 'bad_audio');
  if (fmt.channels !== 1) throw new ProjectError('音频必须是单声道', 'bad_audio');
  if (!Number.isInteger(fmt.sampleRate) || fmt.sampleRate < 8000 || fmt.sampleRate > 96000) {
    throw new ProjectError('音频采样率不受支持', 'bad_audio');
  }
  if (dataOff < 0 || dataLen < 2) throw new ProjectError('音频没有采样数据', 'bad_audio');
  const frames = Math.floor(dataLen / 2);
  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bits: fmt.bits,
    frames,
    durationMs: Math.round((frames / fmt.sampleRate) * 1000),
  };
}

export function sha256Hex(buf: Uint8Array | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function safeId(value: unknown): string {
  if (typeof value !== 'string' || !PROJECT_ID_RE.test(value)) {
    throw new ProjectError('无效的项目 ID', 'bad_id');
  }
  return value;
}

function errorCode(err: unknown): string {
  return err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
}

async function atomicReplace(tmp: string, dest: string): Promise<void> {
  let last: unknown;
  for (let i = 0; i < 6; i += 1) {
    try {
      await fs.promises.rename(tmp, dest);
      return;
    } catch (err) {
      last = err;
      const code = errorCode(err);
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code)) break;
      await new Promise((resolve) => setTimeout(resolve, 25 * (i + 1)));
    }
  }
  throw last instanceof Error ? last : new Error('无法写入文件');
}

export async function writeFileAtomic(dest: string, data: Uint8Array | string): Promise<void> {
  const dir = path.dirname(dest);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(dest)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    await fs.promises.writeFile(tmp, data);
    await atomicReplace(tmp, dest);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function writeFileAtomicSync(dest: string, data: Uint8Array | string): void {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(dest)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, dest);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
}

function parseJsonObject(buf: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf);
  } catch {
    throw new ProjectError('项目文件损坏，无法解析', 'corrupt_project');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProjectError('项目文件格式无效', 'bad_project');
  }
  return parsed as Record<string, unknown>;
}

export class ProjectStore {
  readonly root: string;
  private readonly now: () => number;
  private readonly generateId: () => string;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(opts: { root: string; now?: () => number; generateId?: () => string }) {
    this.root = path.resolve(opts.root);
    this.now = opts.now || (() => Date.now());
    this.generateId = opts.generateId || (() => `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  }

  private projectDir(id: string): string {
    const safe = safeId(id);
    const dir = path.resolve(this.root, safe);
    const rel = path.relative(this.root, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ProjectError('项目路径无效', 'bad_path');
    }
    return dir;
  }

  private projectFile(id: string): string {
    return path.join(this.projectDir(id), 'project.json');
  }

  private audioPath(id: string, takeId: string): string {
    const dir = this.projectDir(id);
    if (!PROJECT_ID_RE.test(takeId)) throw new ProjectError('无效的 take ID', 'bad_id');
    const target = path.resolve(dir, takeAudioFile(takeId));
    const rel = path.relative(dir, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep)[0] !== 'audio') {
      throw new ProjectError('音频路径无效', 'bad_path');
    }
    return target;
  }

  private withLock<T>(id: string, run: () => Promise<T>): Promise<T> {
    const key = safeId(id);
    const prev = this.locks.get(key) || Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    const settled = next.catch(() => undefined);
    this.locks.set(key, settled);
    void settled.finally(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return next;
  }

  private async backupRaw(id: string, fromVersion: number, raw: Buffer): Promise<void> {
    const dir = path.join(this.projectDir(id), 'backup');
    const dest = path.join(dir, `project.v${fromVersion}.json`);
    await writeFileAtomic(dest, raw);
  }

  private async loadUnlocked(id: string): Promise<ProjectFile> {
    const file = this.projectFile(id);
    let raw: Buffer;
    try {
      raw = await fs.promises.readFile(file);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ENOENT') throw new ProjectError('项目不存在或已被删除', 'not_found');
      throw err;
    }
    if (raw.length > PROJECT_LIMITS.projectJsonBytes) {
      throw new ProjectError('项目文件超过大小上限', 'too_large');
    }
    const parsed = parseJsonObject(raw.toString('utf8'));
    const version = projectSchemaVersion(parsed);
    const { project, migratedFrom } = normalizeProject(parsed, this.now());
    if (migratedFrom !== undefined && migratedFrom < PROJECT_SCHEMA_VERSION) {
      await this.backupRaw(id, migratedFrom, raw);
      await writeFileAtomic(file, JSON.stringify(project, null, 2));
    }
    return project;
  }

  private async writeProjectUnlocked(project: ProjectFile): Promise<void> {
    const text = JSON.stringify(project, null, 2);
    if (Buffer.byteLength(text, 'utf8') > PROJECT_LIMITS.projectJsonBytes) {
      throw new ProjectError('项目文件超过大小上限', 'too_large');
    }
    await writeFileAtomic(this.projectFile(project.id), text);
  }

  /** Add a new process ID collision check as well as bad paths. */
  async list(): Promise<ProjectSummary[]> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.root, { withFileTypes: true });
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return [];
      throw err;
    }
    const out: ProjectSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!PROJECT_ID_RE.test(entry.name)) continue;
      const file = path.join(this.projectDir(entry.name), 'project.json');
      try {
        await fs.promises.access(file);
        const project = await this.withLock(entry.name, () => this.loadUnlocked(entry.name));
        out.push(summarizeProject(project));
      } catch (err) {
        if (err instanceof ProjectError && err.code === 'bad_id') continue;
        console.warn('[projects] skipping unreadable project', entry.name, err instanceof Error ? err.message : err);
      }
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  async read(id: string): Promise<ProjectFile> {
    safeId(id);
    return this.withLock(id, () => this.loadUnlocked(id));
  }

  async create(input: {
    title?: string;
    defaultSnapshot?: unknown;
    outputSampleRate?: number;
    id?: string;
  }): Promise<ProjectFile> {
    const id = input.id ? safeId(input.id) : safeId(this.generateId());
    return this.withLock(id, async () => {
      const dir = this.projectDir(id);
      if (fs.existsSync(dir)) throw new ProjectError('项目已存在', 'exists');
      const now = this.now();
      const project = createEmptyProject({
        id,
        title: typeof input.title === 'string' ? input.title : '',
        now,
        outputSampleRate: input.outputSampleRate,
        defaultSnapshot: sanitizePartialSnapshot(input.defaultSnapshot || {}) as Partial<ProjectSnapshot>,
      });
      await fs.promises.mkdir(path.join(dir, 'audio'), { recursive: true });
      await fs.promises.mkdir(path.join(dir, 'backup'), { recursive: true });
      await this.writeProjectUnlocked(project);
      return project;
    });
  }

  async save(id: string, raw: unknown): Promise<ProjectFile> {
    safeId(id);
    return this.withLock(id, async () => {
      const existingFile = this.projectFile(id);
      let existingRaw: Buffer | null = null;
      try {
        existingRaw = await fs.promises.readFile(existingFile);
      } catch (err) {
        if (errorCode(err) !== 'ENOENT') throw err;
      }
      if (!existingRaw) throw new ProjectError('项目不存在或已被删除', 'not_found');

      const existingMeta = normalizeProject(parseJsonObject(existingRaw.toString('utf8')), this.now());
      if (existingMeta.migratedFrom !== undefined) {
        await this.backupRaw(id, existingMeta.migratedFrom, existingRaw);
      }
      const candidate = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { ...(raw as Record<string, unknown>), id }
        : null;
      if (!candidate) throw new ProjectError('项目数据无效', 'bad_project');
      const now = this.now();
      const { project } = normalizeProject({
        ...candidate,
        schemaVersion: PROJECT_SCHEMA_VERSION,
        createdAt: existingMeta.project.createdAt,
        updatedAt: now,
      }, now);
      project.id = id;
      project.createdAt = existingMeta.project.createdAt;
      project.updatedAt = now;
      await this.writeProjectUnlocked(project);
      return project;
    });
  }

  async writeTake(projectId: string, segmentId: string, input: WriteTakeInput): Promise<WriteTakeResult> {
    safeId(projectId);
    if (!PROJECT_ID_RE.test(segmentId)) throw new ProjectError('无效的片段 ID', 'bad_id');
    if (!input || typeof input !== 'object') throw new ProjectError('缺少 take 数据', 'bad_take');
    if (!PROJECT_ID_RE.test(input.takeId)) throw new ProjectError('无效的 take ID', 'bad_id');
    const rawAudio = input.audio;
    if (!(rawAudio instanceof Uint8Array) || rawAudio.byteLength <= 0) {
      throw new ProjectError('缺少音频数据', 'bad_audio');
    }
    if (rawAudio.byteLength > PROJECT_LIMITS.audioBytes) {
      throw new ProjectError('单条音频超过大小上限', 'too_large');
    }
    const audioBuf = Buffer.from(rawAudio.buffer, rawAudio.byteOffset, rawAudio.byteLength);
    const info = wavInfo(audioBuf);
    const snapshot = sanitizeSnapshot(input.snapshot);
    const audioHash = sha256Hex(audioBuf);

    return this.withLock(projectId, async () => {
      const project = await this.loadUnlocked(projectId);
      const segment = findSegment(project, segmentId);
      if (!segment) throw new ProjectError('片段不存在', 'not_found');
      if (segment.locked) throw new ProjectError('片段已锁定，解锁后才能生成', 'locked');
      const exists = project.chapters.some((ch) => ch.segments.some((sg) => sg.takes.some((t) => t.id === input.takeId)));
      if (exists) throw new ProjectError('take ID 重复', 'duplicate_id');

      const now = this.now();
      const take: ProjectTakeFile = {
        id: input.takeId,
        audioFile: takeAudioFile(input.takeId),
        audioHash,
        durationMs: info.durationMs,
        sampleRate: info.sampleRate,
        timeline: Array.isArray(input.timeline) ? input.timeline : [],
        sourceHash: typeof input.sourceHash === 'string' ? input.sourceHash.slice(0, 128) : '',
        ignoredTags: Array.isArray(input.ignoredTags)
          ? input.ignoredTags.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80)).slice(0, PROJECT_LIMITS.ignoredTags)
          : [],
        snapshot,
        createdAt: now,
      };
      const nextProject: ProjectFile = {
        ...project,
        updatedAt: now,
        chapters: project.chapters.map((ch) => ({
          ...ch,
          segments: ch.segments.map((sg) => {
            if (sg.id !== segmentId) return sg;
            return {
              ...sg,
              takes: [...sg.takes, take],
              activeTakeId: take.id,
              state: 'idle' as const,
              stateMessage: '',
            };
          }),
        })),
      };
      const normalized = normalizeProject(nextProject, now).project;
      const audioFile = this.audioPath(projectId, take.id);
      await writeFileAtomic(audioFile, audioBuf);
      try {
        await writeFileAtomic(this.projectFile(projectId), JSON.stringify(normalized, null, 2));
      } catch (err) {
        await fs.promises.rm(audioFile, { force: true }).catch(() => {});
        throw err;
      }
      return { project: normalized, take };
    });
  }

  async readAudio(projectId: string, takeId: string): Promise<Uint8Array | null> {
    safeId(projectId);
    if (!PROJECT_ID_RE.test(takeId)) throw new ProjectError('无效的 take ID', 'bad_id');
    const project = await this.withLock(projectId, () => this.loadUnlocked(projectId));
    const take = project.chapters
      .flatMap((ch) => ch.segments)
      .flatMap((sg) => sg.takes)
      .find((t) => t.id === takeId);
    if (!take) return null;
    if (take.audioFile !== takeAudioFile(takeId)) throw new ProjectError('音频路径无效', 'bad_path');
    try {
      const buf = await fs.promises.readFile(this.audioPath(projectId, takeId));
      if (take.audioHash && sha256Hex(buf) !== take.audioHash) return null;
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch {
      return null;
    }
  }

  /** Moves the project folder into .trash; deleting requires typing its title. */
  async delete(id: string, confirmTitle: string): Promise<{ ok: true; trashName: string }> {
    safeId(id);
    return this.withLock(id, async () => {
      const dir = this.projectDir(id);
      if (!fs.existsSync(dir)) throw new ProjectError('项目不存在或已被删除', 'not_found');
      const project = await this.loadUnlocked(id);
      if (typeof confirmTitle !== 'string' || confirmTitle.trim() !== project.title) {
        throw new ProjectError('项目名称不匹配，未删除', 'confirm_required');
      }
      const trashRoot = path.join(this.root, '.trash');
      await fs.promises.mkdir(trashRoot, { recursive: true });
      const trashName = `${id}-${this.now()}`;
      await fs.promises.rename(dir, path.join(trashRoot, trashName));
      return { ok: true as const, trashName };
    });
  }

  /** Called at startup and before quit. Any in-flight segment is marked as
   *  interrupted so a restart resumes cleanly instead of rerunning finished takes. */
  markRunningInterrupted(): number {
    let changedProjects = 0;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_RE.test(entry.name)) continue;
      const file = path.join(this.root, entry.name, 'project.json');
      try {
        const raw = fs.readFileSync(file, 'utf8');
        const parsed = parseJsonObject(raw);
        const { project } = normalizeProject(parsed, this.now());
        const res = markRunningInterrupted(project);
        if (!res.changed) continue;
        writeFileAtomicSync(file, JSON.stringify(res.project, null, 2));
        changedProjects += 1;
      } catch (err) {
        console.warn('[projects] interrupt recovery skipped', entry.name, err instanceof Error ? err.message : err);
      }
    }
    return changedProjects;
  }

  /** Absolute project directory, for main-process export/import only. */
  resolveProjectPath(id: string): string {
    return this.projectDir(id);
  }

  /** Absolute audio path; callers still must validate take membership. */
  resolveTakeAudioPath(id: string, takeId: string): string {
    return this.audioPath(id, takeId);
  }
}

export function defaultProjectSnapshot(): Partial<ProjectSnapshot> {
  return {
    version: 1,
    kind: 'tts',
    engine: 'local',
    localEngine: 'cosyvoice',
    voiceId: '',
    params: {},
  };
}

export function newProjectDefaults(): { outputSampleRate: number } {
  return { outputSampleRate: DEFAULT_OUTPUT_SAMPLE_RATE };
}

