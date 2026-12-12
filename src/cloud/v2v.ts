// Browser-side segment planner for cloud voice conversion. The backend already
// splits a source at low-energy points when it is available; this fallback
// keeps cloud-only users (local server stopped) working by choosing the
// quietest 50 ms window near each 30-second boundary.
import type { VcSegment } from '../types';

const MAX_SEGMENT_SEC = 30;
const SEARCH_SEC = 2;
const WINDOW_SEC = 0.05;

/**
 * Plan [start, end) segments no longer than 30 s. Each cut lands in the
 * quietest 50 ms window of the last two seconds, so pauses survive and no
 * speech is sliced mid-word when there is any silence to use.
 */
export function planCuts(
  samples: Float32Array,
  rate: number,
  maxSec = MAX_SEGMENT_SEC,
): VcSegment[] {
  if (!samples.length || rate <= 0) return [];
  const maxFrames = Math.max(1, Math.floor(maxSec * rate));
  const searchFrames = Math.max(1, Math.floor(SEARCH_SEC * rate));
  const windowFrames = Math.max(1, Math.floor(WINDOW_SEC * rate));
  const out: VcSegment[] = [];
  let cursor = 0;

  while (samples.length - cursor > maxFrames) {
    const target = cursor + maxFrames;
    const from = Math.max(cursor + Math.floor(maxFrames * 0.8), target - searchFrames);
    let bestCut = target;
    let bestEnergy = Infinity;
    for (let end = target; end - windowFrames > from; end -= windowFrames) {
      const begin = end - windowFrames;
      let energy = 0;
      let n = 0;
      for (let i = begin; i < end; i += 8) { energy += samples[i] * samples[i]; n += 1; }
      const mean = energy / Math.max(1, n);
      if (mean < bestEnergy) {
        bestEnergy = mean;
        bestCut = begin + Math.floor(windowFrames / 2);
      }
    }
    // Only move the cut when the window is actually quiet; a loud stretch is
    // cut clean at 30 s and reported as a hard split instead of drifting.
    const quiet = bestEnergy < 1e-4;
    if (!quiet || bestCut <= cursor) bestCut = Math.min(samples.length, cursor + maxFrames);
    out.push({
      start: cursor / rate,
      end: bestCut / rate,
      hardSplit: !quiet,
    });
    cursor = bestCut;
  }

  if (samples.length - cursor > 0) {
    out.push({ start: cursor / rate, end: samples.length / rate, hardSplit: false });
  }
  return out;
}
