import { useEffect, useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { CAT_LABELS } from '../types';
import type { Voice } from '../types';

const CAT_ORDER = ['user', 'hot', 'dialect', 'lang', 'emo'];

function groupVoices(voices: Voice[], q: string): { cat: string; items: Voice[] }[] {
  const needle = q.trim().toLowerCase();
  const match = (v: Voice) => !needle
    || v.name.toLowerCase().includes(needle)
    || v.tags.some((t) => t.toLowerCase().includes(needle));
  const out: { cat: string; items: Voice[] }[] = [];
  for (const cat of CAT_ORDER) {
    const items = voices.filter((v) => v.cat === cat && match(v));
    if (items.length) out.push({ cat, items });
  }
  const rest = voices.filter((v) => !CAT_ORDER.includes(v.cat) && match(v));
  if (rest.length) out.push({ cat: 'other', items: rest });
  return out;
}

/**
 * The full voice library as a blurred overlay. The composer itself only shows
 * the current voice; picking another one is this one deliberate step, so the
 * grid can afford covers, tags and a search box.
 */
export function VoicePicker({ onClose }: { onClose(): void }) {
  const { voices, currentVoiceId, selectVoice } = useStudio();
  const [q, setQ] = useState('');

  const groups = useMemo(() => groupVoices(voices, q), [voices, q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = (id: string) => { selectVoice(id); onClose(); };

  return (
    <div className="ovl-mask voice-ovl no-chain" onClick={onClose}>
      <div
        className="voice-picker"
        role="dialog"
        aria-modal="true"
        aria-label="选择音色"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="voice-pick-head">
          <b>选择音色</b>
          <span className="synth-count">{voices.length} 个</span>
          <div className="voice-pick-search">
            <Search size={16} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索音色或标签"
              aria-label="搜索音色"
              spellCheck={false}
            />
            {q && (
              <button className="cs-iconbtn sm" aria-label="清除搜索" onClick={() => setQ('')}>
                <X size={14} />
              </button>
            )}
          </div>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="voice-pick-scroll no-chain" role="listbox" aria-label="音色列表">
          {groups.length === 0 && <p className="synth-empty">没有匹配的音色</p>}
          {groups.map((g) => (
            <section className="voice-pick-group" key={g.cat}>
              <h3>{CAT_LABELS[g.cat] || '其他音色'}</h3>
              <div className="voice-pick-grid">
                {g.items.map((v) => {
                  const on = v.id === currentVoiceId;
                  return (
                    <button
                      key={v.id}
                      role="option"
                      aria-selected={on}
                      className={`voice-pick-tile ${on ? 'on' : ''}`}
                      onClick={() => pick(v.id)}
                    >
                      <span className="voice-pick-art" style={coverTint(v.hue)}>
                        <CoverArt name={v.name} hue={v.hue} kind={v.art} />
                      </span>
                      <span className="voice-pick-meta">
                        <b>{v.name}</b>
                        <span>{v.tags.join(' · ') || '自定义音色'}</span>
                      </span>
                      {on && <span className="voice-pick-check"><Check size={14} strokeWidth={3} /></span>}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
