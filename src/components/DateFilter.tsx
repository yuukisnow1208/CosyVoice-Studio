import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { dayKey, dayTitle, parseDayKey, shiftDayKey } from '../historyFormat';
import { Switch } from './Switch';

const portalHost = (): HTMLElement => document.getElementById('app') ?? document.body;
const WEEK_HEAD = ['一', '二', '三', '四', '五', '六', '日'];

function sameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

/** Human summary for the trigger: one day shows the year; a contiguous run
 *  collapses to a range; arbitrary picked days show a count (full list on hover). */
function describeDays(days: string[]): { label: string; title: string } {
  if (days.length === 0) return { label: '全部日期', title: '按日期筛选：全部日期' };
  const sorted = [...days].sort();
  if (sorted.length === 1) return { label: sorted[0], title: `只看 ${sorted[0]}` };
  const contiguous = sorted.every((k, i) => i === 0 || shiftDayKey(sorted[i - 1], 1) === k);
  const title = sorted.join('、');
  if (!contiguous) return { label: `已选 ${sorted.length} 天`, title };
  const start = sorted[0];
  const end = sorted[sorted.length - 1];
  if (start.slice(0, 4) === end.slice(0, 4)) {
    const endShort = sameMonth(start, end) ? end.slice(8) : end.slice(5);
    return { label: `${start.slice(5)} ~ ${endShort}`, title };
  }
  return { label: `${start} ~ ${end}`, title };
}

function monthOf(days: string[]): { y: number; m: number } {
  const anchor = days.length ? [...days].sort()[days.length - 1] : null;
  const d = anchor ? parseDayKey(anchor) : new Date();
  return { y: d.getFullYear(), m: d.getMonth() };
}

/** Calendar date filter for the history page. Single-day mode applies on the
 *  first click; multi-day mode collects a draft and waits for 确定. */
export function DateFilter({ value, onChange }: {
  value: string[];
  onChange: (days: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [multi, setMulti] = useState(false);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [month, setMonth] = useState<{ y: number; m: number }>(() => monthOf(value));
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const place = (popH?: number, popW?: number) => {
    const btn = ref.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const h = popH ?? 430;
    const w = popW ?? 324;
    const m = 12;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - m) top = Math.max(m, r.top - h - 6);
    let left = r.left;
    if (left + w > window.innerWidth - m) left = Math.max(m, r.right - w);
    setPos({ left, top });
  };

  const toggle = () => {
    if (open) { setOpen(false); return; }
    const applied = value.length ? [...value] : [];
    setDraft(new Set(applied));
    setMulti(false);
    setMonth(monthOf(applied));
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
    window.addEventListener('resize', measure);
    document.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      document.removeEventListener('scroll', measure, true);
    };
  }, [open, multi]);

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

  const shown = multi ? draft : new Set(value);
  const today = dayKey(Date.now());
  const first = new Date(month.y, month.m, 1);
  const offset = (first.getDay() + 6) % 7; // Monday-first grid
  const cells = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(month.y, month.m, 1 - offset + i);
    const key = dayKey(d.getTime());
    return {
      key,
      day: d.getDate(),
      inMonth: d.getMonth() === month.m,
      today: key === today,
      selected: shown.has(key),
    };
  });

  const shiftMonth = (delta: number) => {
    const d = new Date(month.y, month.m + delta, 1);
    setMonth({ y: d.getFullYear(), m: d.getMonth() });
  };

  const pick = (key: string) => {
    if (!multi) {
      onChange([key]);
      setOpen(false);
      return;
    }
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const confirmMulti = () => {
    if (draft.size === 0) return;
    onChange([...draft].sort());
    setOpen(false);
  };

  const clearAll = () => {
    onChange([]);
    setDraft(new Set());
    setOpen(false);
  };

  const desc = describeDays(value);

  return (
    <div className="cs-dd hist-date" ref={ref}>
      <button
        type="button"
        className={`cs-dd-btn hist-date-btn ${open ? 'open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="按日期筛选"
        title={desc.title}
        onClick={toggle}
      >
        <CalendarDays size={15} className="hist-date-icon" />
        <span className="cs-dd-label hist-date-label">{desc.label}</span>
        <ChevronDown size={15} className="cs-dd-chev" />
      </button>

      {open && createPortal(
        <div
          ref={popRef}
          className="hist-cal-pop"
          role="dialog"
          aria-label="按日期筛选"
          style={{ position: 'fixed', left: pos.left, top: pos.top }}
        >
          <div className="hist-cal-multi">
            <div className="hist-cal-multi-txt">
              <b>多选日期</b>
              <span>{multi ? '勾选多天，完成后点「确定」生效' : '单击某一天立即筛选'}</span>
            </div>
            <Switch
              on={multi}
              label="多选日期"
              onChange={(v) => {
                setMulti(v);
                setDraft(v ? new Set(value) : new Set());
              }}
            />
          </div>

          <div className="hist-cal-nav">
            <button
              type="button"
              className="cs-iconbtn"
              aria-label="上个月"
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <b>{`${month.y}年${month.m + 1}月`}</b>
            <button
              type="button"
              className="cs-iconbtn"
              aria-label="下个月"
              onClick={() => shiftMonth(1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>

          <div className="hist-cal-grid" role="grid" aria-label={`${month.y}年${month.m + 1}月`}>
            {WEEK_HEAD.map((w) => (
              <span key={w} className="hist-cal-wd" role="columnheader">{w}</span>
            ))}
            {cells.map((c) => (
              <button
                key={c.key}
                type="button"
                role="gridcell"
                className={[
                  'hist-cal-day',
                  c.inMonth ? '' : 'out',
                  c.today ? 'today' : '',
                  c.selected ? 'sel' : '',
                ].filter(Boolean).join(' ')}
                aria-label={dayTitle(c.key)}
                aria-selected={c.selected}
                onClick={() => pick(c.key)}
              >
                {c.day}
              </button>
            ))}
          </div>

          <div className="hist-cal-foot">
            <button type="button" className="cs-text hist-cal-all" onClick={clearAll}>
              全部日期
            </button>
            {multi && (
              <>
                <span className="hist-cal-count">已选 {draft.size} 天</span>
                <button
                  type="button"
                  className="cs-primary hist-cal-ok"
                  disabled={draft.size === 0}
                  onClick={confirmMulti}
                >
                  确定
                </button>
              </>
            )}
          </div>
        </div>,
        portalHost(),
      )}
    </div>
  );
}
