// Task 7: adapt the main-process cloud TTS event stream to the same
// StreamHandlers shape the local WebSocket client (api.streamTts) uses.
import type { StreamHandlers } from '../api';
import type { CloudTtsEvent, CloudTtsRequest } from '../types';

export interface CloudRun {
  promise: Promise<void>;
  cancel(): void;
}

/** Copy odd-offset views: Int16Array requires a two-byte aligned Start. */
function toInt16(pcm: Uint8Array): Int16Array | null {
  const bytes = pcm.byteLength - (pcm.byteLength % 2);
  if (bytes <= 0) return null;
  if (pcm.byteOffset % 2 === 0) {
    return new Int16Array(pcm.buffer, pcm.byteOffset, bytes / 2);
  }
  const copy = new Uint8Array(bytes);
  copy.set(pcm.subarray(0, bytes));
  return new Int16Array(copy.buffer, 0, bytes / 2);
}

export function cloudStreamTts(req: CloudTtsRequest, h: StreamHandlers): CloudRun {
  const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
  if (!bridge) {
    h.onError('当前环境不支持云端合成');
    return { promise: Promise.resolve(), cancel() { /* nothing to stop */ } };
  }

  let settled = false;
  let unsubscribe: (() => void) | null = null;
  let resolvePromise: () => void = () => { /* replaced below */ };
  const promise = new Promise<void>((resolve) => { resolvePromise = resolve; });

  const finish = (): void => {
    if (settled) return;
    settled = true;
    const off = unsubscribe;
    unsubscribe = null;
    try { off?.(); } catch { /* main may already be gone */ }
    resolvePromise();
  };

  // Subscribe before starting so an event that is emitted while the ack is in
  // flight is not lost. Events carry the jobId, so a late event from a cancelled
  // job cannot reach the next run.
  unsubscribe = bridge.onTtsEvent((event: CloudTtsEvent) => {
    if (settled || event.jobId !== req.jobId) return;
    switch (event.type) {
      case 'start':
        h.onStart(event.sampleRate, event.segments, event.ignoredTags);
        break;
      case 'chunk': {
        const pcm = toInt16(event.pcm);
        if (pcm) h.onChunk(pcm);
        break;
      }
      case 'progress':
        h.onSentence?.(event.done, event.total);
        break;
      case 'timeline':
        if (event.timeline.length > 0) h.onTimeline?.(event.timeline);
        break;
      case 'done': {
        const { totalMs, durationSec } = event.metrics;
        h.onDone({
          first_ms: event.metrics.firstMs,
          total_ms: totalMs,
          duration: durationSec,
          rtf: durationSec > 0 ? totalMs / 1000 / durationSec : null,
        });
        finish();
        break;
      }
      case 'error':
        h.onError(event.message);
        finish();
        break;
    }
  });

  // The call itself can throw synchronously (a bridge torn down mid-run);
  // catch it here so the listener above is released and the caller settles.
  try {
    void Promise.resolve(bridge.ttsStart(req)).then((ack) => {
      if (settled) return;
      if (!ack.ok) {
        h.onError(ack.message || '云端合成启动失败');
        finish();
      }
    }).catch((err: unknown) => {
      if (settled) return;
      h.onError(err instanceof Error && err.message ? err.message : '云端合成启动失败');
      finish();
    });
  } catch {
    h.onError('云端合成启动失败');
    finish();
  }

  return {
    promise,
    cancel() {
      if (settled) return;
      finish();
      void Promise.resolve(bridge.ttsCancel(req.jobId)).catch(() => { /* best effort */ });
    },
  };
}