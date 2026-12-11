import { useEffect, useMemo, useState } from 'react';
import { Check, Search, UserRound } from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';
import {
  ALI_MODELS, ALI_VOICES, VOLC_CATEGORIES, VOLC_VOICES, langLabel, voicesForAli,
} from '../cloud/catalog';
import type { CloudVoice } from '../cloud/catalog';
import type { AliModel } from '../types';

/** Stable hue for a cloud voice id (cloud rows have no catalog hue). */
function hashHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

function genderLabel(gender: CloudVoice['gender']): string {
  return gender === 'female' ? '女' : gender === 'male' ? '男' : '';
}

function voiceTags(v: CloudVoice): string {
  const langs = v.langs.map(langLabel).join('/');
  return [genderLabel(v.gender), langs, v.category].filter(Boolean).join(' · ');
}

/**
 * 音色 — cloud counterpart of the local voice list. Filters run over the
 * engine's own catalog; the search matches name, id and description. The
 * selected id is written back as `voiceId` (volc) or `voice` (ali).
 */
export function CloudVoicePicker() {
  const { engine, volcParams, aliParams, setVolcParams, setAliParams } = useStudio();
  const isVolc = engine === 'volc';
  const [search, setSearch] = useState('');
  const [gender, setGender] = useState('');
  const [lang, setLang] = useState('');
  const [category, setCategory] = useState('');
  const [custom, setCustom] = useState('');
  const [notice, setNotice] = useState('');

  const base: CloudVoice[] = useMemo(
    () => (isVolc ? VOLC_VOICES : voicesForAli(aliParams.model)),
    [isVolc, aliParams.model],
  );
  const selectedId = isVolc ? volcParams.voiceId : aliParams.voice;
  const modelHint = ALI_MODELS.find((m) => m.id === aliParams.model)?.hint ?? '';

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

  // a cloned/designed id has no catalog row; show it in the custom field so a
  // model switch cannot make it look like the id was dropped
  useEffect(() => {
    if (isVolc || !selectedId) return;
    if (!ALI_VOICES.some((v) => v.id === selectedId)) setCustom(selectedId);
  }, [isVolc, selectedId]);

  const select = (id: string) => {
    setNotice('');
    if (isVolc) {
      setVolcParams({ voiceId: id });
      return;
    }
    setAliParams({ voice: id });
    // a catalog voice from another model is replaced with that model's default
    if (useStudio.getState().aliParams.voice !== id) {
      setNotice('该音色不属于所选模型，已切换为该模型的默认音色');
    }
  };

  const useCustom = () => {
    const id = custom.trim();
    if (!id) return;
    select(id);
  };

  return (
    <section className="synth-card">
      <div className="synth-card-head">
        <span className="synth-card-icon"><UserRound size={18} /></span>
        <b>音色</b>
        <HelpTip
          label="云端音色：查看说明"
          text="按性别、语种和场景筛选音色。搜索会同时匹配名称、ID 和描述；复刻或设计的音色 ID 可以直接填在下方使用。"
        />
        <span className="synth-count">{filtered.length} 个音色</span>
      </div>

      {!isVolc && (
        <div className="cloud-model">
          <Dropdown
            value={aliParams.model}
            ariaLabel="语音模型"
            options={ALI_MODELS.map((m) => ({ value: m.id, label: m.label }))}
            onChange={(v) => { setNotice(''); setAliParams({ model: v as AliModel }); }}
          />
          {modelHint && <p className="cloud-hint">{modelHint}</p>}
        </div>
      )}

      <div className="hist-search cloud-search">
        <Search size={18} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索名称、ID 或描述"
          aria-label="搜索音色"
        />
      </div>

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

      <div className="synth-voices cloud-voice-list" role="listbox" aria-label="选择云端音色">
        {filtered.map((v) => {
          const on = v.id === selectedId;
          const hue = hashHue(v.id);
          return (
            <button
              key={v.id}
              role="option"
              aria-selected={on}
              className={`synth-voice ${on ? 'on' : ''}`}
              title={v.desc || v.id}
              onClick={() => select(v.id)}
            >
              <span className="synth-voice-cover" style={coverTint(hue)}>
                <CoverArt name={v.name} hue={hue} kind="rings" />
              </span>
              <span className="synth-voice-meta">
                <b>{v.name}</b>
                <span>{voiceTags(v)}</span>
              </span>
              {on && <Check size={18} className="synth-voice-check" />}
            </button>
          );
        })}
        {filtered.length === 0 && <p className="synth-empty">没有匹配的音色，换个筛选条件试试。</p>}
      </div>

      <div className="synth-block cloud-custom">
        <div className="synth-block-head">
          <span>自定义音色</span>
        </div>
        <div className="synth-chip-row synth-free">
          <input
            className="synth-input"
            value={custom}
            onChange={(e) => { setNotice(''); setCustom(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter') useCustom(); }}
            placeholder="填写复刻或设计音色的 ID"
            aria-label="自定义音色 ID"
            spellCheck={false}
          />
          <button className="cs-tonal sm" disabled={!custom.trim()} onClick={useCustom}>
            使用
          </button>
        </div>
        {notice && <p className="cloud-hint bad">{notice}</p>}
        {!isVolc && <p className="cloud-hint">复刻/设计音色必须与所选模型一致</p>}
      </div>
    </section>
  );
}