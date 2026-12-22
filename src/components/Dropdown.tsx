import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type DropdownOpt = { value: string; label: string; disabled?: boolean };

/**
 * Custom single-select dropdown. Replaces the native <select> on the history
 * filters: the whole pill is clickable (the native one only opened when the
 * text itself was hit, not the chevron), and the popup is drawn with the
 * app's surfaces instead of the OS menu, which clashed with the theme.
 *
 * The popup is portaled out of the trigger with fixed coordinates. It used
 * to be an absolutely-positioned child of the trigger, and every pane that
 * folds with the grid-rows collapse clips its content (overflow: hidden is
 * what makes the 0fr→1fr animation work) — a dropdown at the bottom of such
 * a pane opened a popup that was clipped away entirely, looking "empty".
 *
 * The portal target is the #app root, NOT body: the design tokens
 * (--md-surface-container, --state-hover, ...) live on #app[data-theme] and
 * the button reset is `:where(#app button)` — a body-level popup would lose
 * both and render as unstyled white boxes.
 */
const portalHost = (): HTMLElement => document.getElementById('app') ?? document.body;

export function Dropdown({ value, options, onChange, ariaLabel, disabled }: {
  value: string;
  options: DropdownOpt[];
  onChange: (v: string) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  // Estimate before the popup mounts (per-option row ≈ 42px + padding), then
  // re-place with the real measured box once it is in the DOM.
  const place = (popH?: number, popW?: number) => {
    const btn = ref.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const h = popH ?? Math.min(options.length * 42 + 16, 352);
    const w = popW ?? 264;
    const m = 12;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - m) top = Math.max(m, r.top - h - 6); // flip up
    let left = r.left;
    if (left + w > window.innerWidth - m) left = Math.max(m, r.right - w); // keep on-screen
    setPos({ left, top });
  };

  const toggle = () => {
    if (open) { setOpen(false); return; }
    place();
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const pop = popRef.current;
      if (pop) place(pop.offsetHeight, pop.offsetWidth);
    };
    measure();
    // the anchor scrolls with its pane: follow it (or the window resizes)
    const onReflow = () => measure();
    window.addEventListener('resize', onReflow);
    document.addEventListener('scroll', onReflow, true);
    return () => {
      window.removeEventListener('resize', onReflow);
      document.removeEventListener('scroll', onReflow, true);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const cur = options.find((o) => o.value === value) ?? options[0];

  return (
    <div className="cs-dd" ref={ref}>
      <button
        type="button"
        className={`cs-dd-btn ${open ? 'open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={toggle}
      >
        <span className="cs-dd-label">{cur?.label}</span>
        <ChevronDown size={15} className="cs-dd-chev" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          className="cs-dd-pop"
          role="listbox"
          aria-label={ariaLabel}
          style={{ position: 'fixed', left: pos.left, top: pos.top }}
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              disabled={o.disabled}
              className={`cs-dd-opt ${o.value === value ? 'sel' : ''}`}
              onClick={() => { if (o.disabled) return; onChange(o.value); setOpen(false); }}
            >
              <span className="cs-dd-opt-txt">{o.label}</span>
              {o.value === value && <Check size={15} />}
            </button>
          ))}
        </div>,
        portalHost(),
      )}
    </div>
  );
}
