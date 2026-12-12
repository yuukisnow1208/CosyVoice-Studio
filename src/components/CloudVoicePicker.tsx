import { useEffect, useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { Dropdown } from './Dropdown';
import {
  ALI_MODELS, MINIMAX_MODELS, MINIMAX_VOICES, VOLC_CATEGORIES, VOLC_VOICES,
  langLabel, voicesForAli,
} from '../cloud/catalog';
import type { CloudVoice } from '../cloud/catalog';
import { hashHue, voiceTags } from '../cloud/voiceMeta';
import { cloudEngineShort } from '../cloud/engines';
import type { AliModel, MinimaxModel } from '../types';

function CloudTile({ v, sub, on, onClick }: {
  v: CloudVoice;
  sub?: string;
  on: boolean;
  onClick(): void;
}) {
  const hue = hashHue(v.id);
  return (
    <button
      role="option"
      aria-selected={on}
      className={`voice-pick-tile ${on ? 'on' : ''}`}
      title={v.desc || v.id}
      onClick={onClick}
    >
      <span className="voice-pick-art" style={coverTint(hue)}>
        <CoverArt name={v.name} hue={hue} kind="rings" />
      </span>
      <span className="voice-pick-meta">
        <b>{v.name}</b>
        <span>{sub ?? voiceTags(v)}</span>
      </span>
      {on && <span className="voice-pick-check"><Check size={14} strokeWidth={3} /></span>}
    </button>
  );
}

/**
 * Cloud voice library as the same blurred overlay the local library uses:
 * the composer only shows the voice in use, and this is the one deliberate
 * step to change it. The selected id is written back as `voiceId` (volc)
 * or `voice` (ali).
 */
export function CloudVoicePicker({ onClose }: { onClose(): void }) {
  const {
    engine, volcParams, aliParams, minimaxParams,
    cloudVoices, useCloudVoice,
    setVolcParams, setAliParams, setMinimaxParams,
  } = useStudio();
  const isVolc = engine === 'volc';
  const isAli = engine === 'ali';
  const isMinimax = engine === 'minimax';
  const provider = isVolc ? 'volc' : isAli ? 'ali' : 'minimax';
  const [search, setSearch] = useState('');
  const [gender, setGender] = useState('');
  const [lang, setLang] = useState('');
  const [category, setCategory] = useState('');
  const [custom, setCustom] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const base: CloudVoice[] = useMemo(
    () => (isVolc ? VOLC_VOICES : isAli ? voicesForAli(aliParams.model) : MINIMAX_VOICES),
    [isVolc, isAli, aliParams.model],
  );
  const selectedId = isVolc
    ? volcParams.voiceId
    : isAli ? aliParams.voice : minimaxParams.voiceId;
  const modelHint = isAli
    ? ALI_MODELS.find((m) => m.id === aliParams.model)?.hint ?? ''
    : isMinimax ? MINIMAX_MODELS.find((m) => m.id === minimaxParams.model)?.hint ?? '' : '';
  const selectedRow = base.find((v) => v.id === selectedId);
  const selectedSaved = cloudVoices.find((v) => v.engine === provider && v.id === selectedId);
  const customRow: CloudVoice | null = selectedId && !selectedRow && !selectedSaved
    ? { id: selectedId, name: selectedId, gender: '', langs: [], category: '自定义', desc: '' }
    : null;

  const mine = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cloudVoices
      .filter((v) => v.engine === provider)
      .filter((v) => !q || v.name.toLowerCase().includes(q) || v.id.toLowerCase().includes(q))
      .map((v) => ({ rec: v, row: {
        id: v.id,
        name: v.name,
        gender: '',
        langs: [],
        category: '我的云端音色',
        desc: v.model ? `绑定模型 ${v.model}` : v.id,
      } as CloudVoice }));
  }, [cloudVoices, provider, search]);

  const langs = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string }[] = [];
    for (const v of base) {
      for (const code of v.langs) {
        if (seen.has(code)) continue;
        seen.add(code);
        out.push({ value: code, label: langLabel(code) });
      }
    }
    return out;
  }, [base]);

  // A model switch replaces the whole option set: a language picked under the
  // old model is usually absent, so treat it as 全部 instead of filtering to
  // an empty list behind a pill that already reads 全部.
  const activeLang = langs.some((l) => l.value === lang) ? lang : '';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const cat = isVolc ? category : '';
    const out = base.filter((v) => {
      if (q) {
        const hit = v.name.toLowerCase().includes(q)
          || v.id.toLowerCase().includes(q)
          || v.desc.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (gender && v.gender !== gender) return false;
      if (activeLang && !v.langs.includes(activeLang)) return false;
      // compound categories such as 视频配音/角色扮演 match either part
      if (cat && !v.category.split('/').map((s) => s.trim()).includes(cat)) return false;
      return true;
    });
    // keep the current voice in view: a selected default buried 60 rows down
    // looks like nothing is selected at all
    const sel = out.find((v) => v.id === selectedId);
    return sel && out[0]?.id !== selectedId
      ? [sel, ...out.filter((v) => v.id !== selectedId)]
      : out;
  }, [base, search, gender, activeLang, category, isVolc, selectedId]);

  // a cloned/designed id has no catalog row; show it in the footer so a
  // filter or model switch cannot make it look like the id was dropped
  useEffect(() => {
    if (selectedId && !base.some((v) => v.id === selectedId)) setCustom(selectedId);
  }, [base, selectedId]);

  const select = (id: string) => {
    if (isVolc) setVolcParams({ voiceId: id });
    else if (isAli) setAliParams({ voice: id });
    else setMinimaxParams({ voiceId: id });
    onClose();
  };

  const useCustom = () => {
    const id = custom.trim();
    if (id) select(id);
  };

  const count = filtered.length + mine.length + (customRow ? 1 : 0);

  return (
    <div className="ovl-mask voice-ovl no-chain" onClick={onClose}>
      <div
        className="voice-picker cloud-voice-picker"
        role="dialog"
        aria-modal="true"
        aria-label="选择音色"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="voice-pick-head">
          <b>选择音色</b>
          <span className="synth-count">{count} 个</span>
          <div className="voice-pick-search">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索名称、ID 或描述"
              aria-label="搜索音色"
              spellCheck={false}
            />
            {search && (
              <button className="cs-iconbtn sm" aria-label="清除搜索" onClick={() => setSearch('')}>
                <X size={14} />
              </button>
            )}
          </div>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="cloud-pick-toolbar">
          {!isVolc && (
            <div className="cloud-model">
              <Dropdown
                value={isAli ? aliParams.model : minimaxParams.model}
                ariaLabel="语音模型"
                options={isAli
                  ? ALI_MODELS.map((m) => ({ value: m.id, label: m.label }))
                  : MINIMAX_MODELS.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(v) => {
                  if (isAli) setAliParams({ model: v as AliModel });
                  else setMinimaxParams({ model: v as MinimaxModel });
                }}
              />
              {modelHint && <p className="cloud-hint">{modelHint}</p>}
            </div>
          )}
          <div className="cloud-filters">
            <div className="cloud-filter">
              <span>性别</span>
              <Dropdown
                value={gender}
                ariaLabel="性别筛选"
                options={[
                  { value: '', label: '全部' },
                  { value: 'female', label: '女' },
                  { value: 'male', label: '男' },
                ]}
                onChange={setGender}
              />
            </div>
            <div className="cloud-filter">
              <span>语种</span>
              <Dropdown
                value={activeLang}
                ariaLabel="语种筛选"
                options={[{ value: '', label: '全部' }, ...langs]}
                onChange={setLang}
              />
            </div>
            {isVolc && (
              <div className="cloud-filter">
                <span>分类</span>
                <Dropdown
                  value={category}
                  ariaLabel="分类筛选"
                  options={[
                    { value: '', label: '全部' },
                    ...VOLC_CATEGORIES.map((c) => ({ value: c, label: c })),
                  ]}
                  onChange={setCategory}
                />
              </div>
            )}
          </div>
        </div>

        <div className="voice-pick-scroll no-chain" role="listbox" aria-label="云端音色">
          {customRow && (
            <section className="voice-pick-group">
              <h3>当前自定义音色</h3>
              <div className="voice-pick-grid">
                <CloudTile
                  v={customRow}
                  sub={`自定义音色 · ${cloudEngineShort(provider)}`}
                  on
                  onClick={onClose}
                />
              </div>
            </section>
          )}
          {mine.length > 0 && (
            <section className="voice-pick-group">
              <h3>我的云端音色</h3>
              <div className="voice-pick-grid">
                {mine.map(({ rec, row }) => (
                  <CloudTile
                    key={rec.id}
                    v={row}
                    sub={rec.model ? `已绑定 ${rec.model}` : `我的云端音色 · ${cloudEngineShort(provider)}`}
                    on={rec.id === selectedId}
                    onClick={() => { useCloudVoice(rec); onClose(); }}
                  />
                ))}
              </div>
            </section>
          )}
          <section className="voice-pick-group">
            <h3>{isVolc ? '火山音色' : isAli ? '百炼音色' : 'MiniMax 音色'}</h3>
            <div className="voice-pick-grid">
              {filtered.map((v) => (
                <CloudTile
                  key={v.id}
                  v={v}
                  on={v.id === selectedId}
                  onClick={() => select(v.id)}
                />
              ))}
            </div>
            {filtered.length === 0 && (
              <p className="synth-empty">没有匹配的音色，换个筛选条件试试。</p>
            )}
          </section>
        </div>

        <div className="cloud-pick-foot">
          <span className="cloud-pick-label">自定义音色</span>
          <input
            className="synth-input"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') useCustom(); }}
            placeholder="填写复刻或设计音色的 ID"
            aria-label="自定义音色 ID"
            spellCheck={false}
          />
          <button className="cs-tonal sm" disabled={!custom.trim()} onClick={useCustom}>
            使用
          </button>
          <p className="cloud-hint">
            {isAli ? '复刻/设计音色必须与所选模型一致' : '复刻音色可直接填写它的 ID'}
          </p>
        </div>
      </div>
    </div>
  );
}
