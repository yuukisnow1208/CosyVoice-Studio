import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  clampClipRange, detectSilenceRuns, normalizeClipRange, pickInitialClipRange,
  snapRangeToSilence,
} from '../refClip';
import type { TimeRange } from '../refClip';

interface Props {
  samples: Float32Array;
  rate: number;
  duration: number;
  minSeconds: number;
  maxSeconds: number;
  initialRange?: TimeRange | null;
  onApply: (range: TimeRange) => void;
  onCancel: () => void;
}

type DragMode = 'left' | 'right' | 'move' | 'new';

const BARS = 180;

export function RefClipEditor({
  samples, rate, duration, minSeconds, maxSeconds, initialRange, onApply, onCancel,
}: Props) {
  const limits = useMemo(() => ({ minSeconds, maxSeconds }), [minSeconds, maxSeconds]);
  const silenceRuns = useMemo(() => detectSilenceRuns(samples, rate), [samples, rate]);
  const peaks = useMemo(() => {
    const out = new Float32Array(BARS);
    if (samples.length === 0) return out;
    for (let b = 0; b < BARS; b += 1) {
      const from = Math.floor((b / BARS) * samples.length);
      const to = Math.max(from + 1, Math.floor(((b + 1) / BARS) * samples.length));
      let peak = 0;
      for (let i = from; i < to && i < samples.length; i += 1) {
        const a = Math.abs(samples[i]);
        if (a > peak) peak = a;
      }
      out[b] = peak;
    }
    return out;
  }, [samples]);
  const maxPeak = useMemo(() => {
    let m = 0;
    for (let i = 0; i < peaks.length; i += 1) if (peaks[i] > m) m = peaks[i];
    return m || 1;
  }, [peaks]);

  const [range, setRange] = useState<TimeRange>(() => {
    if (initialRange) {
      const checked = normalizeClipRange(initialRange, duration, limits);
      if (checked.ok) return checked.range;
    }
    return pickInitialClipRange(samples, rate, limits);
  });
  const [error, setError] = useState('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ mode: DragMode; anchor: number; range: TimeRange } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const width = canvas.clientWidth || 480;
      const height = canvas.clientHeight || 64;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const style = getComputedStyle(canvas);
      const waveColor = style.getPropertyValue('--md-outline').trim() || '#949597';
      const lineColor = style.getPropertyValue('--md-outline-variant').trim() || '#D2D3D3';
      const primary = style.getPropertyValue('--md-primary').trim() || '#C2410C';
      ctx.fillStyle = lineColor;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(0, height - 1, width, 1);
      ctx.globalAlpha = 1;

      const xOf = (t: number) => (duration > 0 ? (t / duration) * width : 0);
      const x1 = xOf(range.start);
      const x2 = xOf(range.end);
      ctx.fillStyle = primary;
      ctx.globalAlpha = 0.13;
      ctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);
      ctx.globalAlpha = 1;

      const mid = height / 2;
      const span = Math.max(1, mid - 5);
      const barGap = Math.max(1, width / BARS * 0.32);
      const barW = Math.max(1, width / BARS - barGap);
      for (let b = 0; b < BARS; b += 1) {
        const x = (b / BARS) * width;
        const amp = (peaks[b] / maxPeak) * span;
        const y = Math.max(1, amp);
        const active = x + barW / 2 >= x1 && x + barW / 2 <= x2;
        ctx.fillStyle = active ? primary : waveColor;
        ctx.globalAlpha = active ? 0.95 : 0.55;
        ctx.fillRect(x + barGap / 2, mid - y, barW, y * 2);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = primary;
      ctx.fillRect(x1 - 1, 0, 2, height);
      ctx.fillRect(x2 - 1, 0, 2, height);
      ctx.fillRect(x1 - 3, mid - 12, 6, 24);
      ctx.fillRect(x2 - 3, mid - 12, 6, 24);
    };
    draw();
    const canvasEl = canvas;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null;
    ro?.observe(canvasEl);
    window.addEventListener('resize', draw);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', draw);
    };
  }, [duration, maxPeak, peaks, range.end, range.start]);

  const timeAt = (e: ReactPointerEvent<HTMLCanvasElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = Math.min(rect.width, Math.max(0, e.clientX - rect.left));
    return duration > 0 && rect.width > 0 ? (px / rect.width) * duration : 0;
  };

  const minGap = Math.min(duration, Math.max(0.05, minSeconds || 0.05));

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const x1 = (range.start / duration) * rect.width;
    const x2 = (range.end / duration) * rect.width;
    let mode: DragMode;
    if (Math.abs(px - x1) <= 12 && Math.abs(px - x1) <= Math.abs(px - x2)) mode = 'left';
    else if (Math.abs(px - x2) <= 12) mode = 'right';
    else if (px > x1 && px < x2) mode = 'move';
    else mode = 'new';
    const t = timeAt(e);
    dragRef.current = { mode, anchor: t, range };
    if (mode === 'new') setRange(clampClipRange({ start: t, end: t }, duration, limits));
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const t = timeAt(e);
    const base = drag.range;
    let next: TimeRange;
    if (drag.mode === 'left') {
      const start = Math.min(t, base.end - 0.05);
      next = clampClipRange({ start: Math.max(0, start), end: base.end }, duration, limits);
    } else if (drag.mode === 'right') {
      const end = Math.max(t, base.start + 0.05);
      next = clampClipRange({ start: base.start, end: Math.min(duration, end) }, duration, limits);
    } else if (drag.mode === 'move') {
      const len = base.end - base.start;
      const start = clampTo(base.start + (t - drag.anchor), 0, Math.max(0, duration - len));
      next = clampClipRange({ start, end: start + len }, duration, limits);
    } else {
      const a = Math.min(drag.anchor, t);
      const b = Math.max(drag.anchor, t);
      next = clampClipRange({ start: a, end: b }, duration, limits);
    }
    setRange(next);
    setError('');
  };

  const finishDrag = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    setRange((prev) => snapRangeToSilence(prev, silenceRuns, duration, limits));
  };

  const changeStart = (value: number) => {
    setError('');
    setRange(clampClipRange({ start: Math.min(value, range.end - 0.05), end: range.end }, duration, limits));
  };
  const changeEnd = (value: number) => {
    setError('');
    setRange(clampClipRange({ start: range.start, end: Math.max(value, range.start + 0.05) }, duration, limits));
  };

  const apply = () => {
    const checked = normalizeClipRange(range, duration, limits);
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    onApply(checked.range);
  };

  const length = Math.max(0, range.end - range.start);

  return (
    <div className="clip-editor">
      <canvas
        ref={canvasRef}
        className="clip-wave"
        aria-label="参考音频波形与片段选择"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      />
      <div className="clip-sliders">
        <label className="clip-slider-row">
          <span>起点</span>
          <input
            type="range"
            min={0}
            max={Math.max(0, duration)}
            step={0.01}
            value={range.start}
            aria-label="片段起点"
            onChange={(e) => changeStart(Number(e.target.value))}
          />
          <b>{range.start.toFixed(1)}s</b>
        </label>
        <label className="clip-slider-row">
          <span>终点</span>
          <input
            type="range"
            min={0}
            max={Math.max(0, duration)}
            step={0.01}
            value={range.end}
            aria-label="片段终点"
            onChange={(e) => changeEnd(Number(e.target.value))}
          />
          <b>{range.end.toFixed(1)}s</b>
        </label>
      </div>
      <div className="clip-editor-foot">
        <span className="clip-range-meta">{length.toFixed(1)}s · {minSeconds}–{maxSeconds}s</span>
        {error && <span className="clip-error">{error}</span>}
        <div className="clip-editor-actions">
          <button type="button" className="cs-text sm" onClick={onCancel}>取消</button>
          <button
            type="button"
            className="cs-primary sm"
            onClick={apply}
            disabled={duration <= 0 || minGap <= 0}
          >
            使用片段
          </button>
        </div>
      </div>
    </div>
  );
}

function clampTo(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
