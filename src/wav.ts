// Client-side audio → 16-bit mono WAV conversion.
//
// The inference envs ship without ffmpeg, so a browser recording (webm/opus) or
// an exotic container may fail to decode server-side via torchaudio. Chromium
// can decode almost anything, so we normalise here: decode → mono → 24 kHz →
// PCM16 WAV, which torchaudio reads without external helpers.

export const TARGET_RATE = 24000;

export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const total = samples.length;
  const buf = new ArrayBuffer(44 + total * 2);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + total * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);        // fmt chunk size
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, 1, true);         // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);         // block align
  view.setUint16(34, 16, true);        // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export async function resampleMono(mono: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to) return mono;
  const OfflineCtx = window.OfflineAudioContext
    || (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtx) throw new Error('OfflineAudioContext unavailable');
  const frames = Math.max(1, Math.ceil((mono.length * to) / from));
  const ctx = new OfflineCtx(1, frames, to);
  const src = ctx.createBuffer(1, mono.length, from);
  src.getChannelData(0).set(mono);
  const node = ctx.createBufferSource();
  node.buffer = src;
  node.connect(ctx.destination);
  node.start();
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0);
}

/**
 * Decode anything Chromium understands into mono float samples at the file's
 * native rate. Cloud voice conversion slices these samples per segment before
 * resampling each slice to 16 kHz for recognition.
 */
function decodeWavPcm(raw: ArrayBuffer): { samples: Float32Array; rate: number } | null {
  if (raw.byteLength < 44) return null;
  const view = new DataView(raw);
  const tag = (off: number) => String.fromCharCode(
    view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3),
  );
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;

  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let dataOff = -1;
  let dataLen = 0;
  let off = 12;
  while (off + 8 <= raw.byteLength) {
    const id = tag(off);
    const size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= raw.byteLength) {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26 && body + 26 <= raw.byteLength) {
        format = view.getUint16(body + 24, true);
      }
    } else if (id === 'data') {
      dataOff = body;
      dataLen = size === 0xffffffff ? raw.byteLength - body : Math.min(size, raw.byteLength - body);
      break;
    }
    off = body + size + (size % 2);
  }
  if (dataOff < 0 || channels <= 0 || rate <= 0 || dataLen <= 0) return null;
  const bytes = bits / 8;
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > 4) return null;
  if (!(format === 1 || (format === 3 && bits === 32))) return null;
  const frameBytes = bytes * channels;
  const frames = Math.floor(dataLen / frameBytes);
  if (frames <= 0) return null;
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let acc = 0;
    for (let c = 0; c < channels; c++) {
      const p = dataOff + i * frameBytes + c * bytes;
      let v: number;
      if (format === 3) v = view.getFloat32(p, true);
      else if (bits === 8) v = (view.getUint8(p) - 128) / 128;
      else if (bits === 16) v = view.getInt16(p, true) / 32768;
      else if (bits === 24) {
        let s = view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getUint8(p + 2) << 16);
        if (s & 0x800000) s -= 0x1000000;
        v = s / 8388608;
      } else v = view.getInt32(p, true) / 2147483648;
      acc += v;
    }
    mono[i] = acc / channels;
  }
  return { samples: mono, rate };
}

export async function decodeMono(blob: Blob): Promise<{ samples: Float32Array; rate: number }> {
  const raw = await blob.arrayBuffer();
  const wav = decodeWavPcm(raw);
  if (wav) return wav;
  const Ctx = window.AudioContext
    || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error('AudioContext unavailable');
  const ctx = new Ctx();
  let buffer: AudioBuffer;
  try {
    buffer = await ctx.decodeAudioData(raw.slice(0));
  } finally {
    void ctx.close();
  }

  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const mono = new Float32Array(frames);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < frames; i++) mono[i] += data[i] / channels;
  }
  return { samples: mono, rate: buffer.sampleRate };
}

/**
 * Convert any browser-decodable audio file into a mono 24 kHz PCM16 WAV File.
 * Throws when the browser itself cannot decode the input — callers should then
 * fall back to uploading the original file.
 */
export async function toWavFile(file: File, targetRate = TARGET_RATE): Promise<File> {
  const { samples: mono, rate } = await decodeMono(file);
  const pcm = rate === targetRate
    ? mono
    : await resampleMono(mono, rate, targetRate);

  const name = `${file.name.replace(/\.[^.]+$/, '') || 'sample'}.wav`;
  return new File([encodeWav(pcm, targetRate)], name, { type: 'audio/wav' });
}

/**
 * Cut a PCM16 WAV produced by `toWavFile` (or any canonical 44-byte-header
 * WAV) down to `maxSeconds`. Used before ASR so the transcript matches the
 * first 30 seconds that the clone endpoint actually consumes.
 */
export async function trimWavFile(file: File, maxSeconds: number): Promise<File> {
  const raw = await file.arrayBuffer();
  if (raw.byteLength < 44) return file;
  const view = new DataView(raw);
  const magic = String.fromCharCode(
    view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3),
    view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11),
  );
  if (magic !== 'RIFFWAVE') return file;

  const sampleRate = view.getUint32(24, true);
  const blockAlign = view.getUint16(32, true);
  const dataOffset = 44;
  const dataBytes = Math.min(view.getUint32(40, true), raw.byteLength - dataOffset);
  if (!sampleRate || !blockAlign || dataBytes <= 0) return file;

  const keep = Math.min(dataBytes, Math.floor(maxSeconds * sampleRate) * blockAlign);
  if (keep >= dataBytes) return file;

  const out = new Uint8Array(dataOffset + keep);
  out.set(new Uint8Array(raw, 0, dataOffset), 0);
  out.set(new Uint8Array(raw, dataOffset, keep), dataOffset);
  const outView = new DataView(out.buffer);
  outView.setUint32(4, 36 + keep, true);
  outView.setUint32(40, keep, true);
  return new File([out], file.name, { type: 'audio/wav' });
}

/**
 * True when Chromium itself can decode this file. The browser covers
 * wav/mp3/flac/m4a/ogg/webm but NOT Windows containers like wma/wmv — those
 * need the backend's decode chain (ffmpeg) instead.
 */
export async function browserDecodable(file: File): Promise<boolean> {
  try {
    const raw = await file.arrayBuffer();
    const Ctx = window.AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return false;
    const ctx = new Ctx();
    try {
      await ctx.decodeAudioData(raw.slice(0));
    } finally {
      void ctx.close();
    }
    return true;
  } catch {
    return false;
  }
}
