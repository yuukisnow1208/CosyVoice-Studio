// Voice sharing packages (.cvvoice = zip with manifest.json + prompt.wav).
//
// Import is a security boundary: a package comes from another person, so
// everything here treats it as hostile input. The archive is listed first and
// only exact, known entry names are ever extracted; every referenced file is
// hash-checked before the audio is handed to the backend.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export const PACKAGE_SCHEMA = 'cosyvoice.voice-package/1';
export const PACKAGE_EXT = '.cvvoice';

export const LIMITS = {
  packageBytes: 20 * 1024 * 1024,
  uncompressedBytes: 15 * 1024 * 1024,
  entries: 4,
  promptBytes: 10 * 1024 * 1024,
  nameChars: 24,
  tags: 4,
  tagChars: 12,
  transcriptChars: 500,
  minDurationS: 2,
  maxDurationS: 30,
  minSampleRate: 16000,
  maxSampleRate: 48000,
  silenceRms: 0.004,
  clipRatioWarn: 0.2,
};

export const PACKAGE_FILES = ['manifest.json', 'prompt.wav', 'sample.wav', 'transcript.txt'] as const;

import type { CheckItem, CheckStatus, SharePreview } from './voiceShareTypes';
export type { CheckItem, CheckStatus, SharePreview } from './voiceShareTypes';

export interface PackageFileRef {
  file: string;
  bytes: number;
  sha256: string;
}

export interface VoicePackageManifest {
  schema: string;
  created_at: string;
  app?: { name?: string; version?: string };
  voice: {
    name: string;
    tags: string[];
    hue?: number;
    prompt_text: string;
    duration_s?: number;
  };
  audio: PackageFileRef & { format: string; sample_rate: number; channels: number };
  sample?: PackageFileRef;
  transcript?: PackageFileRef;
  author?: string;
  license?: string;
}

export interface WavInfo {
  ok: boolean;
  error?: string;
  sampleRate: number;
  channels: number;
  bits: number;
  durationS: number;
  rms: number;
  clipRatio: number;
}

export interface ArchiveEntry {
  name: string;
  size: number;
  isDir: boolean;
}

// ---------------------------------------------------------------------------
// small helpers

export function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** NFKC + collapse all whitespace (incl. U+3000), trim, casefold. Used to
 *  compare a package transcript with its own manifest copy. */
export function normalizeText(s: string): string {
  return s.normalize('NFKC').replace(/[\s\u3000]+/g, ' ').trim().toLowerCase();
}

export function clipChars(s: string, max: number): string {
  const chars = Array.from(s.trim());
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isSha(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}

// ---------------------------------------------------------------------------
// manifest

export function parseManifest(raw: string): { manifest?: VoicePackageManifest; errors: string[] } {
  const errors: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { errors: ['manifest.json 不是有效的 JSON'] };
  }
  if (!isPlainObject(data)) return { errors: ['manifest.json 顶层必须是对象'] };
  if (data.schema !== PACKAGE_SCHEMA) {
    return { errors: ['分享包版本不受支持，请升级应用后再导入'] };
  }

  const voice = data.voice;
  if (!isPlainObject(voice)) errors.push('缺少 voice 信息');
  else {
    if (typeof voice.name !== 'string' || !voice.name.trim()) errors.push('音色名称为空');
    else if (Array.from(voice.name.trim()).length > LIMITS.nameChars) errors.push(`音色名称超过 ${LIMITS.nameChars} 字`);
    if (!Array.isArray(voice.tags) || voice.tags.some((t) => typeof t !== 'string')) errors.push('标签格式不正确');
    else if (voice.tags.length > LIMITS.tags) errors.push(`标签最多 ${LIMITS.tags} 个`);
    else if (voice.tags.some((t) => !t.trim() || Array.from(t.trim()).length > LIMITS.tagChars)) {
      errors.push(`标签需为 1–${LIMITS.tagChars} 字`);
    }
    if (typeof voice.prompt_text !== 'string' || !voice.prompt_text.trim()) errors.push('台词为空');
    else if (Array.from(voice.prompt_text.trim()).length > LIMITS.transcriptChars) {
      errors.push(`台词超过 ${LIMITS.transcriptChars} 字`);
    }
    if (voice.hue !== undefined && (typeof voice.hue !== 'number' || !(voice.hue >= 0 && voice.hue <= 360))) {
      errors.push('色相值不合法');
    }
    if (voice.duration_s !== undefined) {
      if (typeof voice.duration_s !== 'number'
        || voice.duration_s < LIMITS.minDurationS - 0.5 || voice.duration_s > LIMITS.maxDurationS + 0.5) {
        errors.push('时长信息不合法');
      }
    }
  }

  const audio = data.audio;
  if (!isPlainObject(audio)) errors.push('缺少音频信息');
  else {
    if (audio.file !== 'prompt.wav') errors.push('音频文件名必须是 prompt.wav');
    if (audio.format !== 'wav/pcm_s16le') errors.push('音频格式必须是 wav/pcm_s16le');
    if (typeof audio.sample_rate !== 'number' || !Number.isInteger(audio.sample_rate)
      || audio.sample_rate < LIMITS.minSampleRate || audio.sample_rate > LIMITS.maxSampleRate) {
      errors.push(`采样率需在 ${LIMITS.minSampleRate}–${LIMITS.maxSampleRate} Hz`);
    }
    if (audio.channels !== 1) errors.push('音频必须是单声道');
    if (typeof audio.bytes !== 'number' || !Number.isInteger(audio.bytes)
      || audio.bytes < 44 || audio.bytes > LIMITS.promptBytes) {
      errors.push('音频大小不合法');
    }
    if (!isSha(audio.sha256)) errors.push('音频校验值格式不正确');
  }

  const refCheck = (key: 'sample' | 'transcript', file: string, maxBytes: number): void => {
    const v = data[key];
    if (v === undefined) return;
    if (!isPlainObject(v)) {
      errors.push(`${key} 信息格式不正确`);
      return;
    }
    if (v.file !== file) errors.push(`${key} 文件名必须是 ${file}`);
    if (typeof v.bytes !== 'number' || !Number.isInteger(v.bytes) || v.bytes < 0 || v.bytes > maxBytes) {
      errors.push(`${key} 大小不合法`);
    }
    if (!isSha(v.sha256)) errors.push(`${key} 校验值格式不正确`);
  };
  refCheck('sample', 'sample.wav', LIMITS.promptBytes);
  refCheck('transcript', 'transcript.txt', 2000);

  for (const key of ['author', 'license'] as const) {
    if (data[key] !== undefined && (typeof data[key] !== 'string' || Array.from(data[key] as string).length > 120)) {
      errors.push(`${key} 信息不合法`);
    }
  }
  if (data.created_at !== undefined && typeof data.created_at !== 'string') errors.push('created_at 不合法');

  if (errors.length) return { errors };
  return { manifest: data as unknown as VoicePackageManifest, errors: [] };
}

// ---------------------------------------------------------------------------
// archive listing

export interface ExecResult { code: number; stdout: string; stderr: string }

export function run7za(exe: string, args: string[], cwd?: string): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd, windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => resolve({ code: -1, stdout: '', stderr: e.message }));
    child.on('close', (code) => resolve({
      code: code ?? -1,
      stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(err).toString('utf8'),
    }));
  });
}

export async function listArchive(exe: string, archive: string): Promise<ArchiveEntry[]> {
  const r = await run7za(exe, ['l', '-slt', '-ba', archive]);
  if (r.code !== 0) throw new Error(`无法读取分享包：${r.stderr.trim() || '压缩包损坏'}`);
  const entries: ArchiveEntry[] = [];
  let cur: ArchiveEntry | null = null;
  for (const line of r.stdout.split(/\r?\n/)) {
    if (/^-{6,}$/.test(line.trim())) continue;
    const p = /^Path = (.*)$/.exec(line);
    if (p) {
      if (cur) entries.push(cur);
      cur = { name: p[1].replace(/\\/g, '/'), size: 0, isDir: false };
      continue;
    }
    if (!cur) continue;
    const s = /^Size = (\d+)$/.exec(line);
    if (s) cur.size = Number(s[1]);
    const a = /^Attributes = (.*)$/.exec(line);
    if (a) cur.isDir = /^D/i.test(a[1]) || a[1].includes('D');
  }
  if (cur) entries.push(cur);
  return entries;
}

/** Structural gate. Extraction only ever sees names that passed this. */
export function validateEntries(entries: ArchiveEntry[]): string[] {
  const errors: string[] = [];
  if (!entries.length) return ['分享包是空的'];
  if (entries.length > LIMITS.entries) errors.push('分享包内文件过多');
  const seen = new Set<string>();
  let total = 0;
  for (const e of entries) {
    if (e.isDir) {
      errors.push('分享包内不应包含文件夹');
      continue;
    }
    if (e.name.includes('..') || e.name.startsWith('/') || /^[a-zA-Z]:/.test(e.name)) {
      errors.push(`可疑路径：${e.name}`);
      continue;
    }
    if (!(PACKAGE_FILES as readonly string[]).includes(e.name)) {
      errors.push(`不允许的文件：${e.name}`);
      continue;
    }
    if (seen.has(e.name)) errors.push(`重复文件：${e.name}`);
    seen.add(e.name);
    total += e.size;
  }
  if (!seen.has('manifest.json')) errors.push('缺少 manifest.json');
  if (!seen.has('prompt.wav')) errors.push('缺少 prompt.wav');
  if (total > LIMITS.uncompressedBytes) errors.push('解压后体积超过上限');
  const prompt = entries.find((e) => e.name === 'prompt.wav');
  if (prompt && prompt.size > LIMITS.promptBytes) errors.push('参考音频超过 10 MB');
  return errors;
}

/** `e` flattens paths: even a crafted `..\..\x` entry lands inside dest. */
export async function extractArchive(exe: string, archive: string, dest: string): Promise<void> {
  fs.mkdirSync(dest, { recursive: true });
  const r = await run7za(exe, ['e', '-y', '-bd', `-o${dest}`, archive]);
  if (r.code !== 0) throw new Error(`解压失败：${r.stderr.trim() || '未知错误'}`);
}

export async function createZip(exe: string, cwd: string, out: string, files: string[]): Promise<void> {
  const r = await run7za(exe, ['a', '-tzip', '-mx=9', '-bd', out, ...files], cwd);
  if (r.code !== 0) throw new Error(`打包失败：${r.stderr.trim() || '未知错误'}`);
}

// ---------------------------------------------------------------------------
// wav

export function parseWav(buf: Buffer): WavInfo {
  const fail = (error: string): WavInfo => ({
    ok: false, error, sampleRate: 0, channels: 0, bits: 0, durationS: 0, rms: 0, clipRatio: 0,
  });
  if (buf.length < 44) return fail('音频文件不完整');
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return fail('不是有效的 WAV 文件');
  }
  let fmt: { audioFormat: number; channels: number; sampleRate: number; bits: number } | null = null;
  let dataOff = -1;
  let dataLen = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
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
  if (!fmt) return fail('缺少 WAV 格式信息');
  if (fmt.audioFormat !== 1) return fail('音频必须是未压缩 PCM');
  if (fmt.bits !== 16) return fail('音频必须是 16 位 PCM');
  if (fmt.channels < 1 || fmt.channels > 2) return fail('声道数不受支持');
  if (fmt.sampleRate < 8000 || fmt.sampleRate > 96000) return fail('采样率不受支持');
  if (dataOff < 0 || dataLen < 2) return fail('音频没有采样数据');

  const count = Math.floor(dataLen / 2);
  const stride = Math.max(1, Math.floor(count / 200000));
  let sum = 0;
  let samples = 0;
  let clipped = 0;
  for (let i = 0; i < count; i += stride) {
    const v = buf.readInt16LE(dataOff + i * 2) / 32768;
    sum += v * v;
    samples += 1;
    if (Math.abs(v) >= 0.985) clipped += 1;
  }
  const rms = samples ? Math.sqrt(sum / samples) : 0;
  return {
    ok: true,
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bits: 16,
    durationS: count / fmt.channels / fmt.sampleRate,
    rms,
    clipRatio: samples ? clipped / samples : 0,
  };
}

// ---------------------------------------------------------------------------
// export staging

export interface ExportPlan {
  manifest: VoicePackageManifest;
  files: string[];
}

export function buildExportStaging(opts: {
  voiceDir: string;
  stageDir: string;
  appVersion: string;
  createdAt?: string;
}): ExportPlan {
  const metaRaw = fs.readFileSync(path.join(opts.voiceDir, 'meta.json'), 'utf8');
  const meta = JSON.parse(metaRaw) as Record<string, unknown>;
  const promptSrc = path.join(opts.voiceDir, 'prompt.wav');
  if (!fs.existsSync(promptSrc)) throw new Error('该音色缺少参考音频，无法导出');
  const prompt = fs.readFileSync(promptSrc);
  const wav = parseWav(prompt);
  if (!wav.ok) throw new Error(`参考音频无效：${wav.error}`);
  if (wav.durationS < LIMITS.minDurationS || wav.durationS > LIMITS.maxDurationS) {
    throw new Error('参考音频时长不在 2–30 秒之间');
  }

  const name = clipChars(String(meta.name ?? '我的音色'), LIMITS.nameChars) || '我的音色';
  const tags = (Array.isArray(meta.tags) ? meta.tags : [])
    .filter((t): t is string => typeof t === 'string' && !!t.trim())
    .slice(0, LIMITS.tags)
    .map((t) => clipChars(t, LIMITS.tagChars));
  const promptText = clampText(String(meta.prompt_text ?? ''), LIMITS.transcriptChars);

  fs.copyFileSync(promptSrc, path.join(opts.stageDir, 'prompt.wav'));
  fs.writeFileSync(path.join(opts.stageDir, 'transcript.txt'), promptText, 'utf8');

  const manifest: VoicePackageManifest = {
    schema: PACKAGE_SCHEMA,
    created_at: opts.createdAt ?? new Date().toISOString(),
    app: { name: 'CosyVoice Studio', version: opts.appVersion },
    voice: {
      name,
      tags,
      hue: typeof meta.hue === 'number' ? meta.hue : undefined,
      prompt_text: promptText,
      duration_s: Math.round(wav.durationS * 100) / 100,
    },
    audio: {
      file: 'prompt.wav',
      format: 'wav/pcm_s16le',
      sample_rate: wav.sampleRate,
      channels: wav.channels,
      bytes: prompt.length,
      sha256: sha256(prompt),
    },
    transcript: {
      file: 'transcript.txt',
      bytes: Buffer.byteLength(promptText, 'utf8'),
      sha256: sha256(Buffer.from(promptText, 'utf8')),
    },
  };

  const files = ['manifest.json', 'prompt.wav', 'transcript.txt'];
  const sampleSrc = path.join(opts.voiceDir, 'sample.wav');
  if (fs.existsSync(sampleSrc)) {
    const sample = fs.readFileSync(sampleSrc);
    const sampleWav = parseWav(sample);
    if (sampleWav.ok && sample.length <= LIMITS.promptBytes) {
      fs.copyFileSync(sampleSrc, path.join(opts.stageDir, 'sample.wav'));
      manifest.sample = { file: 'sample.wav', bytes: sample.length, sha256: sha256(sample) };
      files.splice(2, 0, 'sample.wav');
    }
  }

  fs.writeFileSync(path.join(opts.stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return { manifest, files };
}

function clampText(s: string, max: number): string {
  const chars = Array.from(s.trim());
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max).join('');
}

// ---------------------------------------------------------------------------
// import inspection

export interface InspectOptions {
  archivePath: string;
  sevenZip: string;
  workDir: string;
}

export interface InspectResult {
  ok: boolean;
  report: CheckItem[];
  manifest?: VoicePackageManifest;
  promptPath?: string;
  promptSha?: string;
  preview?: SharePreview;
}

export async function inspectPackage(opts: InspectOptions): Promise<InspectResult> {
  const report: CheckItem[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string): void => {
    report.push({ id, label, status, detail });
  };

  let size = 0;
  try {
    size = fs.statSync(opts.archivePath).size;
  } catch {
    add('file', '包体检查', 'fail', '文件不存在或无法读取');
    return { ok: false, report };
  }
  const head = Buffer.alloc(4);
  try {
    const fd = fs.openSync(opts.archivePath, 'r');
    fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
  } catch { /* handled by magic check below */ }
  if (size > LIMITS.packageBytes) {
    add('file', '包体检查', 'fail', `分享包超过 ${Math.round(LIMITS.packageBytes / 1048576)} MB 上限`);
    return { ok: false, report };
  }
  if (head.toString('latin1') !== 'PK\x03\x04') {
    add('file', '包体检查', 'fail', '不是有效的音色分享包（缺少 ZIP 头）');
    return { ok: false, report };
  }
  add('file', '包体检查', 'pass', `${(size / 1024).toFixed(0)} KB · ZIP 容器`);

  let entries: ArchiveEntry[];
  try {
    entries = await listArchive(opts.sevenZip, opts.archivePath);
  } catch (e) {
    add('entries', '目录结构', 'fail', e instanceof Error ? e.message : '无法读取');
    return { ok: false, report };
  }
  const entryErrors = validateEntries(entries);
  if (entryErrors.length) {
    add('entries', '目录结构', 'fail', entryErrors.join('；'));
    return { ok: false, report };
  }
  add('entries', '目录结构', 'pass', `${entries.length} 个文件：${entries.map((e) => e.name).join('、')}`);

  const extracted = path.join(opts.workDir, 'extracted');
  try {
    await extractArchive(opts.sevenZip, opts.archivePath, extracted);
  } catch (e) {
    add('entries', '目录结构', 'fail', e instanceof Error ? e.message : '解压失败');
    return { ok: false, report };
  }

  const manifestRaw = readCapped(path.join(extracted, 'manifest.json'), 64 * 1024);
  if (manifestRaw === null) {
    add('manifest', '清单格式', 'fail', 'manifest.json 读取失败或过大');
    return { ok: false, report };
  }
  const parsed = parseManifest(manifestRaw);
  if (!parsed.manifest) {
    add('manifest', '清单格式', 'fail', parsed.errors.join('；'));
    return { ok: false, report };
  }
  const manifest = parsed.manifest;
  add('manifest', '清单格式', 'pass', `${manifest.voice.name} · ${manifest.voice.tags.join('、') || '无标签'}`);

  const expected: { key: string; file: string; ref?: PackageFileRef }[] = [
    { key: '音频', file: 'prompt.wav', ref: manifest.audio },
    { key: '样本', file: 'sample.wav', ref: manifest.sample },
    { key: '台词', file: 'transcript.txt', ref: manifest.transcript },
  ];
  const present = new Set(entries.map((e) => e.name));
  const hashProblems: string[] = [];
  for (const item of expected) {
    if (!item.ref) {
      if (present.has(item.file)) hashProblems.push(`${item.file} 未在清单中登记`);
      continue;
    }
    const p = path.join(extracted, item.file);
    if (!present.has(item.file) || !fs.existsSync(p)) {
      hashProblems.push(`缺少 ${item.file}`);
      continue;
    }
    const bytes = fs.readFileSync(p);
    if (bytes.length !== item.ref.bytes) hashProblems.push(`${item.file} 大小与清单不符`);
    else if (sha256(bytes) !== item.ref.sha256) hashProblems.push(`${item.file} 校验失败（内容被修改）`);
  }
  if (hashProblems.length) {
    add('hashes', '文件完整性', 'fail', hashProblems.join('；'));
    return { ok: false, report };
  }
  add('hashes', '文件完整性', 'pass', '所有文件校验值一致');

  const promptBuf = fs.readFileSync(path.join(extracted, 'prompt.wav'));
  const wav = parseWav(promptBuf);
  if (!wav.ok) {
    add('audio', '音频内容', 'fail', wav.error ?? '音频无效');
    return { ok: false, report };
  }
  if (wav.sampleRate !== manifest.audio.sample_rate) {
    add('audio', '音频内容', 'fail', '清单中的采样率与音频不符');
    return { ok: false, report };
  }
  if (wav.durationS < LIMITS.minDurationS || wav.durationS > LIMITS.maxDurationS) {
    add('audio', '音频内容', 'fail', `时长 ${wav.durationS.toFixed(1)} 秒，需在 2–30 秒之间`);
    return { ok: false, report };
  }
  if (wav.rms < LIMITS.silenceRms) {
    add('audio', '音频内容', 'fail', '音频接近静音，无法作为克隆样本');
    return { ok: false, report };
  }
  if (wav.clipRatio > LIMITS.clipRatioWarn) {
    add('audio', '音频内容', 'warn',
      `${wav.durationS.toFixed(1)} 秒 · 音量 ${(20 * Math.log10(wav.rms)).toFixed(1)} dBFS · 削波较多，克隆效果可能不佳`);
  } else {
    add('audio', '音频内容', 'pass',
      `${wav.durationS.toFixed(1)} 秒 · ${wav.sampleRate} Hz · 单声道 · 音量 ${(20 * Math.log10(wav.rms)).toFixed(1)} dBFS`);
  }

  if (manifest.transcript) {
    const text = fs.readFileSync(path.join(extracted, 'transcript.txt'), 'utf8');
    if (normalizeText(text) !== normalizeText(manifest.voice.prompt_text)) {
      add('transcript', '台词一致', 'fail', 'transcript.txt 与清单中的台词不一致');
      return { ok: false, report };
    }
    add('transcript', '台词一致', 'pass', '文本与清单一致');
  }

  const preview: SharePreview = {
    name: manifest.voice.name,
    tags: manifest.voice.tags,
    hue: manifest.voice.hue ?? 24,
    durationS: wav.durationS,
    transcript: manifest.voice.prompt_text,
    author: manifest.author,
    appVersion: manifest.app?.version,
    createdAt: manifest.created_at,
  };
  return {
    ok: !report.some((r) => r.status === 'fail'),
    report,
    manifest,
    promptPath: path.join(extracted, 'prompt.wav'),
    promptSha: manifest.audio.sha256,
    preview,
  };
}

function readCapped(file: string, cap: number): string | null {
  try {
    const st = fs.statSync(file);
    if (st.size > cap) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}
