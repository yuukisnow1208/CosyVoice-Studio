// Main-process-only building blocks shared by the cloud clients
// (deepseek.ts / volc.ts / aliyun.ts) and the IPC layer (ipc.ts).
import type { CloudErrorCode, SentenceStamp } from './contract';

/** Every failure a cloud client reports: a stable code plus a Chinese message for the UI. */
export class CloudError extends Error {
  readonly code: CloudErrorCode;
  /** raw server code/message or request id, for the "详情" line; never contains a key */
  readonly detail?: string;

  constructor(code: CloudErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.detail = detail;
  }
}

/** Where a TTS client delivers audio. ipc.ts implements it and forwards to the renderer. */
export interface TtsSink {
  /** exactly once, before the first chunk */
  start(info: { sampleRate: number; segments: number }): void;
  /** raw 16-bit LE mono PCM bytes of any length; the IPC layer re-aligns odd tails */
  chunk(pcm: Uint8Array): void;
  /** segments (volc) or sentences (ali) finished so far */
  progress(done: number, total: number): void;
  /** cumulative sentence timeline, emitted only when the provider returns alignment data */
  timeline?(stamps: SentenceStamp[]): void;
}

export interface SynthOutcome {
  /** server request/task id for troubleshooting */
  requestId?: string;
}

/** Mask a secret for logs and the settings UI: "sk-…a1b2". */
export function maskSecret(value: string): string {
  const v = value.trim();
  if (!v) return '';
  if (v.length <= 8) return '…' + v.slice(-2);
  return v.slice(0, 3) + '…' + v.slice(-4);
}
