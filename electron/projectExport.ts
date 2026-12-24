// Main-process project export/import. Audio never enters the renderer here:
// WAV assembly streams one take at a time from disk, and the reusable project
// package is hash-checked before anything is copied into userData/projects.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  PROJECT_ID_RE,
  PROJECT_LIMITS,
  PROJECT_SCHEMA_VERSION,
  ProjectError,
  activeTakeOf,
  normalizeProject,
  orderedChapters,
  projectAllTakes,
  type ProjectFile,
  type ProjectLayoutSummary,
  type ProjectSegmentFile,
  type ProjectTakeFile,
} from './projectModel';
import { wavInfo } from './projectStore';
import { createZip, listArchive, run7za, type ArchiveEntry } from './voicePackage';

export const PROJECT_PACKAGE_SCHEMA = 'cosyvoice.project-package/1';
export const PROJECT_PACKAGE_EXT = '.cvproj';

export const PROJECT_EXPORT_LIMITS = {
  packageBytes: 2 * 1024 * 1024 * 1024,
  entries: 5000,
  audioBytes: PROJECT_LIMITS.audioBytes,
} as const;

export type SubtitleLevel = 'sentence' | 'segment';

export interface ProjectLayoutSegment {
  chapterId: string;
  segmentId: string;
  index: number;
  text: string;
  takeId: string;
  pausedBeforeMs: number;
  pausedAfterMs: number;
  audioStartMs: number;
  audioEndMs: number;
  durationMs: number;
  outputSamples: number;
  pauseBeforeSamples: number;
  pauseAfterSamples: number;
  inputSampleRate: number;
  inputFrames: number;
  resampled: boolean;
  timeline: { index: number; text: string; start: number; end: number }[];
}

export interface ProjectLayout {
  outputSampleRate: number;
  segments: ProjectLayoutSegment[];
  skipped: { segmentId: string; takeId: string; reason: string }[];
  resampledTakes: { takeId: string; from: number; to: number }[];
  subtitleLevel: SubtitleLevel;
  hasAlignment: boolean;
  totalSamples: number;
  totalMs: number;
}

interface WavSourceMeta {
  sampleRate: number;
  channels: number;
  bits: number;
  frames: number;
  dataOffset: number;
  dataBytes: number;
}

function readWavMeta(file: string): WavSourceMeta {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 44) throw new ProjectError('音频文件不完整', 'bad_audio');
    const head = Buffer.alloc(12);
    if (fs.readSync(fd, head, 0, 12, 0) !== 12) throw new ProjectError('音频文件不完整', 'bad_audio');
    if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
      throw new ProjectError('不是有效的 WAV 文件', 'bad_audio');
    }
    let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
    let dataOffset = -1;
    let dataBytes = 0;
    let off = 12;
    const chunkHead = Buffer.alloc(8);
    while (off + 8 <= size) {
      if (fs.readSync(fd, chunkHead, 0, 8, off) !== 8) break;
      const id = chunkHead.toString('ascii', 0, 4);
      const len = chunkHead.readUInt32LE(4);
      const body = off + 8;
      if (id === 'fmt ' && len >= 16 && body + 16 <= size) {
        const fmtBuf = Buffer.alloc(16);
        fs.readSync(fd, fmtBuf, 0, 16, body);
        fmt = {
          format: fmtBuf.readUInt16LE(0),
          channels: fmtBuf.readUInt16LE(2),
          sampleRate: fmtBuf.readUInt32LE(4),
          bits: fmtBuf.readUInt16LE(14),
        };
      } else if (id === 'data') {
        dataOffset = body;
        dataBytes = Math.min(len, size - body);
        break;
      }
      off = body + len + (len % 2);
    }
    if (!fmt) throw new ProjectError('音频缺少格式信息', 'bad_audio');
    if (fmt.format !== 1 || fmt.bits !== 16) throw new ProjectError('音频必须是 16 位 PCM WAV', 'bad_audio');
    if (fmt.channels < 1 || fmt.channels > 2) throw new ProjectError('音频声道数不受支持', 'bad_audio');
    if (!Number.isInteger(fmt.sampleRate) || fmt.sampleRate < 8000 || fmt.sampleRate > 96000) {
      throw new ProjectError('音频采样率不受支持', 'bad_audio');
    }
    if (dataOffset < 0 || dataBytes < 2) throw new ProjectError('音频没有采样数据', 'bad_audio');
    const frames = Math.floor(dataBytes / (fmt.channels * 2));
    return {
      sampleRate: fmt.sampleRate,
      channels: fmt.channels,
      bits: fmt.bits,
      frames,
      dataOffset,
      dataBytes,
    };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* noop */ }
    }
  }
}

function resolveTakeFile(projectDir: string, take: ProjectTakeFile): string {
  const expected = `audio/${take.id}.wav`;
  if (take.audioFile !== expected) throw new ProjectError('take 音频路径无效', 'bad_path');
  const resolvedDir = path.resolve(projectDir);
  const target = path.resolve(resolvedDir, take.audioFile);
  const rel = path.relative(resolvedDir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep)[0] !== 'audio') {
    throw new ProjectError('take 音频路径越界', 'bad_path');
  }
  return target;
}

function msFromSamples(samples: number, rate: number): number {
  return Math.round((samples * 1000) / rate);
}

function clampPause(ms: unknown): number {
  const n = typeof ms === 'number' && Number.isFinite(ms) ? ms : 0;
  return Math.max(0, Math.min(PROJECT_LIMITS.pauseMs, Math.round(n)));
}

export function computeProjectLayout(project: ProjectFile, projectDir: string): ProjectLayout {
  const norm = normalizeProject(project).project;
  const rate = norm.outputSampleRate;
  const segments: ProjectLayoutSegment[] = [];
  const skipped: ProjectLayout['skipped'] = [];
  const resampledTakes: ProjectLayout['resampledTakes'] = [];
  let cursorSamples = 0;
  let index = 0;

  for (const chapter of orderedChapters(norm)) {
    for (const seg of chapter.segments as ProjectSegmentFile[]) {
      const take = activeTakeOf(seg) as ProjectTakeFile | null;
      if (!take) continue;
      let meta: WavSourceMeta;
      try {
        meta = readWavMeta(resolveTakeFile(projectDir, take));
      } catch (err) {
        skipped.push({ segmentId: seg.id, takeId: take.id, reason: err instanceof Error ? err.message : '音频无法读取' });
        continue;
      }
      const pauseBeforeSamples = Math.round((clampPause(seg.pauseBeforeMs) * rate) / 1000);
      const pauseAfterSamples = Math.round((clampPause(seg.pauseAfterMs) * rate) / 1000);
      const outputSamples = meta.sampleRate === rate
        ? meta.frames
        : Math.max(1, Math.round((meta.frames * rate) / meta.sampleRate));
      const audioStartSamples = cursorSamples + pauseBeforeSamples;
      const audioEndSamples = audioStartSamples + outputSamples;
      cursorSamples = audioEndSamples + pauseAfterSamples;
      const resampled = meta.sampleRate !== rate;
      if (resampled) {
        resampledTakes.push({ takeId: take.id, from: meta.sampleRate, to: rate });
      }
      const audioStartMs = msFromSamples(audioStartSamples, rate);
      const audioEndMs = msFromSamples(audioEndSamples, rate);
      const timeline = take.timeline
        .filter((s) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
        .map((s) => ({
          index: s.index,
          text: s.text,
          start: Math.max(0, s.start),
          end: Math.max(s.start, s.end),
        }));
      segments.push({
        chapterId: chapter.id,
        segmentId: seg.id,
        index,
        text: seg.text,
        takeId: take.id,
        pausedBeforeMs: msFromSamples(pauseBeforeSamples, rate),
        pausedAfterMs: msFromSamples(pauseAfterSamples, rate),
        audioStartMs,
        audioEndMs,
        durationMs: Math.max(0, audioEndMs - audioStartMs),
        outputSamples,
        pauseBeforeSamples,
        pauseAfterSamples,
        inputSampleRate: meta.sampleRate,
        inputFrames: meta.frames,
        resampled,
        timeline,
      });
      index += 1;
    }
  }

  const hasAlignment = segments.length > 0 && segments.every((s) => s.timeline.length > 0);
  return {
    outputSampleRate: rate,
    segments,
    skipped,
    resampledTakes,
    subtitleLevel: hasAlignment ? 'sentence' : 'segment',
    hasAlignment,
    totalSamples: cursorSamples,
    totalMs: msFromSamples(cursorSamples, rate),
  };
}

function writeAll(fd: number, buf: Buffer): void {
  let offset = 0;
  while (offset < buf.length) {
    offset += fs.writeSync(fd, buf, offset, buf.length - offset);
  }
}

function writeSilence(fd: number, samples: number): void {
  if (samples <= 0) return;
  const chunkSamples = 32768;
  const zero = Buffer.alloc(chunkSamples * 2);
  let left = samples;
  while (left > 0) {
    const n = Math.min(left, chunkSamples);
    writeAll(fd, n === chunkSamples ? zero : zero.subarray(0, n * 2));
    left -= n;
  }
}

function decodeTakeSamples(file: string, meta: WavSourceMeta, buf: Buffer): Int16Array {
  const frames = meta.frames;
  const out = new Int16Array(frames);
  const channels = meta.channels;
  if (channels === 1) {
    for (let i = 0; i < frames; i += 1) {
      out[i] = buf.readInt16LE(meta.dataOffset + i * 2);
    }
    return out;
  }
  for (let i = 0; i < frames; i += 1) {
    const base = meta.dataOffset + i * 4;
    const l = buf.readInt16LE(base);
    const r = buf.readInt16LE(base + 2);
    out[i] = Math.max(-32768, Math.min(32767, Math.round((l + r) / 2)));
  }
  return out;
}

function writeTakePcm(fd: number, file: string, meta: WavSourceMeta, targetRate: number, expectedOutputSamples: number): void {
  const buf = fs.readFileSync(file);
  const samples = decodeTakeSamples(file, meta, buf);
  const chunk = new Int16Array(32768);
  let chunkLen = 0;
  const flush = (): void => {
    if (!chunkLen) return;
    const bytes = Buffer.alloc(chunkLen * 2);
    for (let i = 0; i < chunkLen; i += 1) bytes.writeInt16LE(chunk[i], i * 2);
    writeAll(fd, bytes);
    chunkLen = 0;
  };
  if (meta.sampleRate === targetRate) {
    for (let i = 0; i < samples.length; i += 1) {
      chunk[chunkLen] = samples[i];
      chunkLen += 1;
      if (chunkLen === chunk.length) flush();
    }
    flush();
    if (samples.length !== expectedOutputSamples) {
      throw new ProjectError('音频导出长度计算不一致', 'export_mismatch');
    }
    return;
  }
  const inRate = meta.sampleRate;
  const outLen = expectedOutputSamples;
  const n = samples.length;
  let written = 0;
  for (let j = 0; j < outLen; j += 1) {
    const pos = (j * inRate) / targetRate;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = samples[Math.min(n - 1, Math.max(0, i0))];
    const b = samples[Math.min(n - 1, Math.max(0, i0 + 1))];
    const v = Math.round(a + (b - a) * frac);
    chunk[chunkLen] = Math.max(-32768, Math.min(32767, v));
    chunkLen += 1;
    written += 1;
    if (chunkLen === chunk.length) flush();
  }
  flush();
  if (written !== expectedOutputSamples) {
    throw new ProjectError('音频导出长度计算不一致', 'export_mismatch');
  }
}

function replaceFileSync(tmp: string, dest: string): void {
  try {
    fs.renameSync(tmp, dest);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (!['EEXIST', 'EPERM', 'EACCES'].includes(code)) throw err;
    try { fs.rmSync(dest, { force: true }); } catch { /* noop */ }
    fs.renameSync(tmp, dest);
  }
}

export interface WavExportResult {
  path: string;
  bytes: number;
  layout: ProjectLayout;
}

export function exportProjectWav(project: ProjectFile, projectDir: string, destPath: string): WavExportResult {
  const layout = computeProjectLayout(project, projectDir);
  const outDir = path.dirname(destPath);
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = path.join(outDir, `.${path.basename(destPath)}.part-${process.pid}-${Date.now()}`);
  const fd = fs.openSync(tmp, 'w');
  let succeeded = false;
  try {
    fs.writeSync(fd, Buffer.alloc(44));
    const norm = normalizeProject(project).project;
    const segmentMap = new Map<string, ProjectSegmentFile>();
    for (const ch of norm.chapters) {
      for (const seg of ch.segments as ProjectSegmentFile[]) segmentMap.set(seg.id, seg);
    }
    for (const seg of layout.segments) {
      const orig = segmentMap.get(seg.segmentId);
      if (!orig) throw new ProjectError('片段不存在', 'not_found');
      const take = activeTakeOf(orig) as ProjectTakeFile | null;
      if (!take || take.id !== seg.takeId) throw new ProjectError('当前 take 在导出过程中发生变化', 'export_changed');
      writeSilence(fd, seg.pauseBeforeSamples);
      const file = resolveTakeFile(projectDir, take);
      const meta = readWavMeta(file);
      writeTakePcm(fd, file, meta, layout.outputSampleRate, seg.outputSamples);
      writeSilence(fd, seg.pauseAfterSamples);
    }
    const dataBytes = layout.totalSamples * 2;
    if (dataBytes > 0xffffff00) throw new ProjectError('导出音频超过 WAV 大小上限', 'too_large');
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + dataBytes, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(layout.outputSampleRate, 24);
    header.writeUInt32LE(layout.outputSampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(dataBytes, 40);
    fs.writeSync(fd, header, 0, 44, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    replaceFileSync(tmp, destPath);
    succeeded = true;
    const stat = fs.statSync(destPath);
    return { path: destPath, bytes: stat.size, layout };
  } finally {
    if (!succeeded) {
      try { fs.closeSync(fd); } catch { /* noop */ }
      try { fs.rmSync(tmp, { force: true }); } catch { /* noop */ }
    }
  }
}

export interface SubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
}

export function buildSubtitleCues(project: ProjectFile, layout: ProjectLayout): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const norm = normalizeProject(project).project;
  const segMap = new Map<string, ProjectSegmentFile>();
  for (const ch of norm.chapters) {
    for (const seg of ch.segments as ProjectSegmentFile[]) segMap.set(seg.id, seg);
  }
  for (const item of layout.segments) {
    if (layout.subtitleLevel === 'sentence' && item.timeline.length) {
      for (const stamp of item.timeline) {
        const start = Math.max(item.audioStartMs, Math.min(item.audioEndMs, item.audioStartMs + Math.round(stamp.start * 1000)));
        const end = Math.max(start, Math.min(item.audioEndMs, item.audioStartMs + Math.round(stamp.end * 1000)));
        if (stamp.text.trim()) cues.push({ startMs: start, endMs: end, text: stamp.text.trim() });
      }
    } else {
      const orig = segMap.get(item.segmentId);
      const text = (orig?.text || item.text || '').trim();
      if (text) cues.push({ startMs: item.audioStartMs, endMs: item.audioEndMs, text });
    }
  }
  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return cues;
}

export function fmtSrtTimestamp(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const milli = total % 1000;
  const p = (n: number, len = 2): string => String(n).padStart(len, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(milli, 3)}`;
}

export function fmtVttTimestamp(ms: number): string {
  return fmtSrtTimestamp(ms).replace(',', '.');
}

export function formatSrt(cues: SubtitleCue[]): string {
  return cues.map((c, i) => `${i + 1}\n${fmtSrtTimestamp(c.startMs)} --> ${fmtSrtTimestamp(c.endMs)}\n${c.text.replace(/\r?\n/g, ' ')}\n`).join('\n');
}

export function formatVtt(cues: SubtitleCue[]): string {
  const body = cues.map((c) => `${fmtVttTimestamp(c.startMs)} --> ${fmtVttTimestamp(c.endMs)}\n${c.text.replace(/\r?\n/g, ' ')}\n`).join('\n');
  return `WEBVTT\n\n${body}`;
}

export function exportProjectSubtitles(
  project: ProjectFile,
  projectDir: string,
  destPath: string,
  kind: 'srt' | 'vtt',
): { path: string; layout: ProjectLayout; cues: SubtitleCue[] } {
  const layout = computeProjectLayout(project, projectDir);
  const cues = buildSubtitleCues(project, layout);
  const text = kind === 'srt' ? formatSrt(cues) : formatVtt(cues);
  const outDir = path.dirname(destPath);
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = path.join(outDir, `.${path.basename(destPath)}.part-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    replaceFileSync(tmp, destPath);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* noop */ }
  }
  return { path: destPath, layout, cues };
}

export function exportProjectJson(project: ProjectFile, destPath: string): { path: string } {
  const norm = normalizeProject(project).project;
  const outDir = path.dirname(destPath);
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = path.join(outDir, `.${path.basename(destPath)}.part-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(norm, null, 2), 'utf8');
    replaceFileSync(tmp, destPath);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* noop */ }
  }
  return { path: destPath };
}

// ---------------------------------------------------------------- package

export interface ProjectPackageFileRef {
  path: string;
  bytes: number;
  sha256: string;
}

export interface ProjectPackageManifest {
  schema: string;
  createdAt: string;
  app?: { name?: string; version?: string };
  project: { id: string; title: string; schemaVersion: number };
  files: ProjectPackageFileRef[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function normalizeArchiveName(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function validateProjectPackageEntries(entries: ArchiveEntry[]): string[] {
  const errors: string[] = [];
  if (!entries.length) return ['项目包是空的'];
  if (entries.length > PROJECT_EXPORT_LIMITS.entries) errors.push('项目包内文件过多');
  const seen = new Set<string>();
  let total = 0;
  let hasManifest = false;
  let hasProject = false;
  for (const entry of entries) {
    const name = normalizeArchiveName(entry.name);
    if (entry.isDir) {
      errors.push('项目包内不应包含文件夹');
      continue;
    }
    if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('..') || name.includes('\0')) {
      errors.push(`可疑路径：${entry.name}`);
      continue;
    }
    if (seen.has(name)) {
      errors.push(`重复文件：${name}`);
      continue;
    }
    seen.add(name);
    if (name === 'manifest.json') {
      hasManifest = true;
    } else if (name === 'project.json') {
      hasProject = true;
    } else if (/^audio\/[A-Za-z0-9_-]{1,64}\.wav$/.test(name)) {
      // expected audio
    } else {
      errors.push(`不允许的文件：${name}`);
    }
    if (entry.size > PROJECT_EXPORT_LIMITS.audioBytes) errors.push(`文件过大：${name}`);
    total += entry.size;
  }
  if (!hasManifest) errors.push('缺少 manifest.json');
  if (!hasProject) errors.push('缺少 project.json');
  if (total > PROJECT_EXPORT_LIMITS.packageBytes) errors.push('项目包解压后超过大小上限');
  return errors;
}

export function parseProjectPackageManifest(raw: string): ProjectPackageManifest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ProjectError('项目包清单不是有效的 JSON', 'bad_package');
  }
  if (!isRecord(data)) throw new ProjectError('项目包清单格式无效', 'bad_package');
  if (data.schema !== PROJECT_PACKAGE_SCHEMA) {
    throw new ProjectError('项目包版本不受支持，请升级应用后再导入', 'bad_package');
  }
  if (!isRecord(data.project)) throw new ProjectError('项目包缺少项目信息', 'bad_package');
  const id = data.project.id;
  const title = data.project.title;
  if (typeof id !== 'string' || !PROJECT_ID_RE.test(id)) throw new ProjectError('项目包项目 ID 无效', 'bad_id');
  if (typeof title !== 'string' || !title.trim()) throw new ProjectError('项目包项目名称为空', 'bad_package');
  if (!Array.isArray(data.files)) throw new ProjectError('项目包缺少校验清单', 'bad_package');
  const files: ProjectPackageFileRef[] = [];
  const seen = new Set<string>();
  for (const row of data.files) {
    if (!isRecord(row)) throw new ProjectError('项目包校验项无效', 'bad_package');
    const p = row.path;
    if (typeof p !== 'string') throw new ProjectError('项目包校验路径无效', 'bad_package');
    const normalized = normalizeArchiveName(p);
    if (p !== normalized) throw new ProjectError('项目包校验路径格式无效', 'bad_path');
    if (normalized !== 'project.json' && !/^audio\/[A-Za-z0-9_-]{1,64}\.wav$/.test(normalized)) {
      throw new ProjectError(`项目包包含不允许的路径：${normalized}`, 'bad_path');
    }
    if (seen.has(normalized)) throw new ProjectError(`项目包校验项重复：${normalized}`, 'duplicate_id');
    seen.add(normalized);
    if (typeof row.bytes !== 'number' || !Number.isInteger(row.bytes) || row.bytes < 0 || row.bytes > PROJECT_EXPORT_LIMITS.audioBytes) {
      throw new ProjectError('项目包文件大小无效', 'bad_package');
    }
    if (typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) {
      throw new ProjectError('项目包校验值格式无效', 'bad_package');
    }
    files.push({ path: normalized, bytes: row.bytes, sha256: row.sha256 });
  }
  if (!seen.has('project.json')) throw new ProjectError('项目包缺少 project.json 校验项', 'bad_package');
  return {
    schema: PROJECT_PACKAGE_SCHEMA,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt.slice(0, 64) : new Date(0).toISOString(),
    app: isRecord(data.app)
      ? {
        ...(typeof data.app.name === 'string' ? { name: data.app.name.slice(0, 80) } : {}),
        ...(typeof data.app.version === 'string' ? { version: data.app.version.slice(0, 40) } : {}),
      }
      : undefined,
    project: { id, title: title.slice(0, PROJECT_LIMITS.title), schemaVersion: Number(data.project.schemaVersion) || 0 },
    files,
  };
}

export async function exportProjectPackage(opts: {
  project: ProjectFile;
  projectDir: string;
  destPath: string;
  sevenZip: string;
  appVersion?: string;
  now?: number;
}): Promise<{ path: string; manifest: ProjectPackageManifest; bytes: number }> {
  const project = normalizeProject(opts.project).project;
  const takes = projectAllTakes(project);
  const takeIds = new Set<string>();
  for (const take of takes) {
    if (takeIds.has(take.id)) throw new ProjectError(`重复的 take ID：${take.id}`, 'duplicate_id');
    takeIds.add(take.id);
  }
  const stage = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cvproj-pack-'));
  try {
    const projectText = JSON.stringify(project, null, 2);
    await fs.promises.writeFile(path.join(stage, 'project.json'), projectText, 'utf8');
    const files: ProjectPackageFileRef[] = [{
      path: 'project.json',
      bytes: Buffer.byteLength(projectText, 'utf8'),
      sha256: crypto.createHash('sha256').update(projectText).digest('hex'),
    }];
    await fs.promises.mkdir(path.join(stage, 'audio'), { recursive: true });
    const zipList = ['manifest.json', 'project.json'];
    for (const take of takes) {
      const src = resolveTakeFile(opts.projectDir, take);
      if (!fs.existsSync(src)) throw new ProjectError(`项目音频缺失：${take.id}`, 'missing_audio');
      const stat = await fs.promises.stat(src);
      if (stat.size > PROJECT_EXPORT_LIMITS.audioBytes) throw new ProjectError('音频文件超过大小上限', 'too_large');
      const rel = take.audioFile;
      const dest = path.join(stage, rel);
      await fs.promises.copyFile(src, dest);
      const digest = crypto.createHash('sha256').update(await fs.promises.readFile(dest)).digest('hex');
      if (take.audioHash && take.audioHash !== digest) {
        throw new ProjectError(`项目音频校验失败：${take.id}`, 'corrupt_audio');
      }
      files.push({ path: rel, bytes: stat.size, sha256: digest });
      zipList.push(rel);
    }
    const manifest: ProjectPackageManifest = {
      schema: PROJECT_PACKAGE_SCHEMA,
      createdAt: new Date(opts.now ?? Date.now()).toISOString(),
      ...(opts.appVersion ? { app: { name: 'Voice Desktop', version: opts.appVersion.slice(0, 40) } } : {}),
      project: { id: project.id, title: project.title, schemaVersion: PROJECT_SCHEMA_VERSION },
      files,
    };
    await fs.promises.writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    const zipPath = path.join(stage, 'package.zip');
    await createZip(opts.sevenZip, stage, zipPath, zipList);
    const outDir = path.dirname(opts.destPath);
    await fs.promises.mkdir(outDir, { recursive: true });
    const tmpDest = path.join(outDir, `.${path.basename(opts.destPath)}.part-${process.pid}-${Date.now()}`);
    try {
      await fs.promises.copyFile(zipPath, tmpDest);
      await fs.promises.rename(tmpDest, opts.destPath);
    } catch (err) {
      await fs.promises.rm(tmpDest, { force: true }).catch(() => {});
      throw err;
    }
    const stat = await fs.promises.stat(opts.destPath);
    return { path: opts.destPath, manifest, bytes: stat.size };
  } finally {
    await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

function verifyExtractedTree(root: string, expectedFiles: Set<string>): void {
  const found = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) throw new ProjectError('项目包包含链接文件', 'bad_package');
      if (entry.isDirectory()) {
        if (!(rel === 'audio' || rel === '')) throw new ProjectError(`项目包包含不支持的目录：${rel}`, 'bad_package');
        walk(full);
        continue;
      }
      if (!entry.isFile()) throw new ProjectError('项目包包含特殊文件', 'bad_package');
      if (!expectedFiles.has(rel)) throw new ProjectError(`项目包包含未声明的文件：${rel}`, 'bad_package');
      found.add(rel);
    }
  };
  walk(root);
  for (const expected of expectedFiles) {
    if (!found.has(expected)) throw new ProjectError(`项目包缺少文件：${expected}`, 'bad_package');
  }
}

export async function importProjectPackage(opts: {
  archivePath: string;
  projectsRoot: string;
  sevenZip: string;
  now?: number;
}): Promise<{ project: ProjectFile; path: string }> {
  const stat = await fs.promises.stat(opts.archivePath).catch(() => null);
  if (!stat || !stat.isFile()) throw new ProjectError('项目包不存在或已被移动', 'not_found');
  if (stat.size > PROJECT_EXPORT_LIMITS.packageBytes) throw new ProjectError('项目包超过大小上限', 'too_large');
  const entries = await listArchive(opts.sevenZip, opts.archivePath);
  const errors = validateProjectPackageEntries(entries);
  if (errors.length) throw new ProjectError(errors[0], 'bad_package');
  const allowedEntries = new Set(entries.map((e) => normalizeArchiveName(e.name)));

  await fs.promises.mkdir(opts.projectsRoot, { recursive: true });
  const stage = await fs.promises.mkdtemp(path.join(opts.projectsRoot, '.import-extract-'));
  const finalTmp = await fs.promises.mkdtemp(path.join(opts.projectsRoot, '.import-final-'));
  let committed = false;
  try {
    const res = await run7za(opts.sevenZip, ['x', '-y', '-bd', `-o${stage}`, opts.archivePath]);
    if (res.code !== 0) throw new ProjectError(`项目包解压失败：${res.stderr.trim() || '压缩包损坏'}`, 'bad_package');
    verifyExtractedTree(stage, allowedEntries);

    const manifestRaw = await fs.promises.readFile(path.join(stage, 'manifest.json'), 'utf8');
    const manifest = parseProjectPackageManifest(manifestRaw);
    const manifestFiles = new Map(manifest.files.map((f) => [f.path, f]));
    const expectedTree = new Set<string>(['manifest.json', ...manifestFiles.keys()]);
    if (expectedTree.size !== allowedEntries.size) throw new ProjectError('项目包文件与清单不一致', 'bad_package');
    for (const name of allowedEntries) {
      if (!expectedTree.has(name)) throw new ProjectError(`项目包包含未声明的文件：${name}`, 'bad_package');
    }
    for (const ref of manifest.files) {
      const file = path.join(stage, ref.path);
      const st = await fs.promises.stat(file);
      if (!st.isFile() || st.size !== ref.bytes) throw new ProjectError(`项目包文件大小不匹配：${ref.path}`, 'bad_package');
      if (sha256File(file) !== ref.sha256) throw new ProjectError(`项目包文件校验失败：${ref.path}`, 'bad_package');
    }

    const projectRaw = await fs.promises.readFile(path.join(stage, 'project.json'), 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(projectRaw);
    } catch {
      throw new ProjectError('项目包内的项目文件损坏', 'corrupt_project');
    }
    if (!isRecord(parsed)) throw new ProjectError('项目包内的项目文件格式无效', 'bad_project');
    const now = opts.now ?? Date.now();
    const { project: parsedProject } = normalizeProject(parsed, now);
    if (manifest.project.id !== parsedProject.id) throw new ProjectError('项目包清单与项目 ID 不一致', 'bad_package');
    const projectId = parsedProject.id;
    const dest = path.join(path.resolve(opts.projectsRoot), projectId);
    if (fs.existsSync(dest)) throw new ProjectError('相同 ID 的项目已存在，拒绝导入', 'duplicate_id');

    const expectedAudio = new Set<string>();
    const updatedChapters = parsedProject.chapters.map((ch) => ({
      ...ch,
      segments: ch.segments.map((seg) => ({
        ...seg,
        takes: seg.takes.map((take) => {
          const rel = `audio/${take.id}.wav`;
          const ref = manifestFiles.get(rel);
          if (!ref) throw new ProjectError(`项目包缺少音频：${rel}`, 'missing_audio');
          if (expectedAudio.has(rel)) throw new ProjectError(`项目包音频重复：${rel}`, 'duplicate_id');
          expectedAudio.add(rel);
          const file = path.join(stage, rel);
          const bytes = fs.readFileSync(file);
          const info = wavInfo(bytes);
          const digest = sha256File(file);
          if (digest !== ref.sha256) throw new ProjectError(`音频校验失败：${rel}`, 'corrupt_audio');
          if (take.audioHash && take.audioHash !== digest) throw new ProjectError(`音频与快照记录不一致：${rel}`, 'corrupt_audio');
          return {
            ...take,
            audioFile: rel,
            audioHash: digest,
            sampleRate: info.sampleRate,
            durationMs: info.durationMs,
          };
        }),
      })),
    }));
    for (const ref of manifest.files) {
      if (ref.path === 'project.json') continue;
      if (!expectedAudio.has(ref.path)) throw new ProjectError(`项目包包含未引用的音频：${ref.path}`, 'bad_package');
    }
    const project: ProjectFile = {
      ...parsedProject,
      id: projectId,
      createdAt: parsedProject.createdAt,
      updatedAt: now,
      chapters: updatedChapters,
    };

    await fs.promises.mkdir(path.join(finalTmp, 'audio'), { recursive: true });
    await fs.promises.mkdir(path.join(finalTmp, 'backup'), { recursive: true });
    for (const rel of expectedAudio) {
      await fs.promises.copyFile(path.join(stage, rel), path.join(finalTmp, rel));
    }
    await fs.promises.writeFile(path.join(finalTmp, 'project.json'), JSON.stringify(project, null, 2), 'utf8');
    if (fs.existsSync(dest)) throw new ProjectError('相同 ID 的项目已存在，拒绝导入', 'duplicate_id');
    await fs.promises.rename(finalTmp, dest);
    committed = true;
    return { project, path: dest };
  } finally {
    await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
    if (!committed) await fs.promises.rm(finalTmp, { recursive: true, force: true }).catch(() => {});
  }
}
