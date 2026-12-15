import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export type SlidingBox = { x: number; y: number; w: number; h: number };

/** Measure a sliding highlight against the active child inside a positioned root.
 *  Layout offsets are used first so hover lift/scale never wobbles the mark. */
export function useSlidingMark<T extends HTMLElement = HTMLElement>(
  activeSelector: string,
  activeKey: string,
) {
  const rootRef = useRef<T | null>(null);
  const boxRef = useRef<SlidingBox | null>(null);
  const [box, setBox] = useState<SlidingBox | null>(null);
  const [ready, setReady] = useState(false);

  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const active = root.querySelector<HTMLElement>(activeSelector);
    if (!active) return;

    let cur: HTMLElement | null = active;
    let ox = 0;
    let oy = 0;
    let reached = false;
    while (cur && cur !== root) {
      ox += cur.offsetLeft;
      oy += cur.offsetTop;
      const parent = cur.offsetParent as HTMLElement | null;
      if (parent === root) { reached = true; break; }
      if (!parent) break;
      cur = parent;
    }

    const rr = root.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    const w = active.offsetWidth || ar.width;
    const h = active.offsetHeight || ar.height;
    if (!w && !h) return;
    const next: SlidingBox = reached
      ? { x: ox, y: oy, w, h }
      : { x: ar.left - rr.left + root.scrollLeft, y: ar.top - rr.top + root.scrollTop, w, h };

    const prev = boxRef.current;
    if (!prev || prev.x !== next.x || prev.y !== next.y || prev.w !== next.w || prev.h !== next.h) {
      boxRef.current = next;
      setBox(next);
    }
  }, [activeSelector]);

  useLayoutEffect(() => {
    measure();
    const root = rootRef.current;
    if (!root) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    ro?.observe(root);
    const active = root.querySelector<HTMLElement>(activeSelector);
    if (active) ro?.observe(active);
    window.addEventListener('resize', measure);
    const raf = requestAnimationFrame(() => setReady(true));
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      cancelAnimationFrame(raf);
    };
  }, [activeKey, measure, activeSelector]);

  return { rootRef, box, ready, measure };
}
