import { useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { useStudio, voicesForEngine } from '../store';
import { CoverArt, coverTint } from '../art';
import { CAT_LABELS, LOCAL_ENGINE_LABELS } from '../types';
import type { Voice } from '../types';
import { voiceFit, voiceFitTitle } from '../voiceFit';
import { ModalMask } from './ModalMask';
import { useShallow } from 'zustand/react/shallow';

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
  const { voices, currentVoiceId, selectVoice, engine, localEngine, localParams } = useStudio(useShallow((s) => ({ voices: s.voices, currentVoiceId: s.currentVoiceId, selectVoice: s.selectVoice, engine: s.engine, localEngine: s.localEngine, localParams: s.localParams })));
  const voxMode = String(localParams.voxcpm?.mode || '');
  const [q, setQ] = useState('');
  const activeVoices = useMemo(
    () => (engine === 'local' ? voicesForEngine(voices, localEngine) : voices),
    [engine, localEngine, voices],
  );

  const groups = useMemo(() => groupVoices(activeVoices, q), [activeVoices, q]);

  const pick = (id: string) => { selectVoice(id); onClose(); };

  return (
    <ModalMask className="ovl-mask voice-ovl no-chain" onClose={onClose} onClick={onClose}>
      <div
        className="voice-picker"
        role="dialog"
        aria-modal="true"
        aria-label="选择音色"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="voice-pick-head">
          <b>选择音色</b>
          <span className="synth-count">
            {activeVoices.length} 个
            {engine === 'local' ? ` · ${LOCAL_ENGINE_LABELS[localEngine]}` : ''}
          </span>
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
          {groups.length === 0 && (
            <p className="synth-empty">
              {activeVoices.length === 0
                ? `${LOCAL_ENGINE_LABELS[localEngine]} 还没有可用音色，请先在声音克隆创建或导入`
                : '没有匹配的音色'}
            </p>
          )}
          {groups.map((g) => (
            <section className="voice-pick-group" key={g.cat}>
              <h3>{CAT_LABELS[g.cat] || '其他音色'}</h3>
              <div className="voice-pick-grid">
                {g.items.map((v) => {
                  const on = v.id === currentVoiceId;
                  const fit = engine === 'local' ? voiceFit(v, localEngine, { voxMode }) : null;
                  const blocked = fit?.status === 'blocked';
                  const fitParts = fit
                    ? (blocked ? [fit.reason] : (fit.hints.length ? fit.hints : fit.summaryParts))
                    : [];
                  const title = voiceFitTitle(fit);
                  return (
                    <button
                      key={v.id}
                      role="option"
                      aria-selected={on}
                      aria-disabled={blocked || undefined}
                      disabled={blocked}
                      title={title}
                      className={`voice-pick-tile ${on ? 'on' : ''}${blocked ? ' blocked' : ''}`}
                      onClick={() => { if (!blocked) pick(v.id); }}
                    >
                      <span className="voice-pick-art" style={coverTint(v.hue)}>
                        <CoverArt name={v.name} hue={v.hue} kind={v.art} />
                      </span>
                      <span className="voice-pick-meta">
                        <b>{v.name}</b>
                        <span>{v.tags.join(' · ') || '自定义音色'}</span>
                        {fit && fitParts.length > 0 && (
                          <em className={`voice-pick-fit ${blocked ? 'bad' : fit.status === 'warn' ? 'warn' : ''}`}>
                            {fitParts.map((part, i) => (
                              <span key={i}>{i > 0 ? ' · ' : ''}{part}</span>
                            ))}
                          </em>
                        )}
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
    </ModalMask>
  );
}
