import { useEffect, useRef, useState } from 'react';
import {
  AudioWaveform, Play, Pause, Square, Download, Type, UserRound, Check, Server,
  SlidersHorizontal, ChevronDown, Dices, Minus, Plus, RotateCcw, X, BookmarkPlus, Trash2,
} from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { CHIP_GROUPS, INSTRUCT_CHIPS, TAG_INSERTS } from '../types';
import type { TonePreset, TonePresetParams } from '../types';
import { HelpTip } from './HelpTip';
import { Dropdown } from './Dropdown';
import { Collapse } from './Collapse';
import { Switch } from './StreamPage';
import { CloudExpression } from './CloudExpression';
import { CloudParams } from './CloudParams';
import { CloudVoicePicker } from './CloudVoicePicker';
import { PolishButton, PolishPanel } from './PolishPanel';
import { ENGINE_OPTIONS, canSynthesize, cloudVoiceName } from '../cloud/engines';
import type { TtsEngineId } from '../types';

const BARS = 48;

/** What a preset has to match to count as "the one in use": the selected chips
 *  (order-insensitive), the free-form line, and every delivery knob. Anything
 *  the user then touches drops the match, which is why the select falls back
 *  to 不套用 instead of pretending the preset is still applied. */
function toneSig(chips: string[], custom: string, p: TonePresetParams): string {
  return [
    [...chips].sort().join(','),
    custom.trim(),
    p.speed, p.topK, p.flowSteps, p.maxRatio, p.minRatio, p.sentMinLen, p.textFrontend,
  ].join('|');
}

function ParamRow({ label, value, hint, children }: {
  label: string; value: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="synth-param">
      <div className="synth-param-head">
        <span>{label}</span>
        {hint && <em>{hint}</em>}
        <b>{value}</b>
      </div>
      {children}
    </div>
  );
}

/**
 * 合成 — the composer as a page of its own.
 *
 * It used to be a pop-over sheet docked to the bottom bar, which meant the two
 * things you always need (which voice, which tone) were either outside the
 * sheet or crammed into one wrapping row. As a real destination it can show
 * the voice list, group the tone chips by kind, and keep the result next to
 * the text you just wrote.
 *
 * Every knob the reference webui exposes (speed, seed, sampling, flow steps,
 * length ratios, frontend, free-form instruct) lives in 合成参数 as a
 * per-synthesis override; the 对外服务 page exposes the API instead.
 */
export function SynthPage() {
  const {
    voices, currentVoiceId, selectVoice,
    text, setText, chips, toggleChip, setGroupChip, customInstruct, setCustomInstruct,
    synthParams, synthDirty, setSynthParams, resetSynthParams,
    status, genProgress, genTotal, genDone, generate, serverOnline, lastRunSeed,
    engine, cloud, setEngine, volcParams, aliParams, ignoredTags, runLabel,
    waveBars, liveBars, playedRatio, timeLabel, paused, hasAudio,
    togglePlay, replay, downloadWav, lastMetrics, setView,
    tonePresets, saveTonePreset, applyTonePreset, deleteTonePreset,
  } = useStudio();

  const taRef = useRef<HTMLTextAreaElement>(null);
  // caret 位置必须自己记：点按钮会先把焦点抢走，textarea 一失去焦点
  // selectionStart 就归零，于是标记永远落在文字末尾
  const caretRef = useRef(-1);
  const [advOpen, setAdvOpen] = useState(false);
  // the parameter pane folds like the service-page cards; remembered per install
  const [paramsFold, setParamsFold] = useState(() => localStorage.getItem('cosy-params-fold') === '1');
  useEffect(() => { localStorage.setItem('cosy-params-fold', paramsFold ? '1' : '0'); }, [paramsFold]);
  const [stuck, setStuck] = useState(false);
  const [naming, setNaming] = useState(false);
  const [presetName, setPresetName] = useState('');
  const generating = status === 'generating';
  const playing = status === 'playing';
  // 自己添加（克隆）的音色永远排在最上面：那是用户自己的声音，翻找成本最高
  const orderedVoices = [
    ...voices.filter((v) => v.source === 'user'),
    ...voices.filter((v) => v.source !== 'user'),
  ];
  const voice = orderedVoices.find((v) => v.id === currentVoiceId) || orderedVoices[0];
  const canGenerate = canSynthesize({ engine, serverOnline, cloud }) && (text.trim().length > 0 || generating);
  // cloud header: engine picker left of the primary button, plus a key hint
  const cloudProvider = engine === 'volc' || engine === 'ali' ? engine : null;
  const cloudName = engine === 'volc' ? '火山引擎' : engine === 'ali' ? '百炼' : '';
  const needsKey = cloudProvider !== null && !cloud?.secrets[cloudProvider]?.set;
  const desktopOnly = typeof window !== 'undefined' && !window.studio;
  const engineOptions = ENGINE_OPTIONS.map((o) => ({
    value: o.id,
    label: o.id !== 'local' && desktopOnly ? `${o.label}（桌面版可用）` : o.label,
  }));
  const pct = Math.round(genProgress * 100);
  const p = synthParams;
  const dialect = chips.find((c) => INSTRUCT_CHIPS.some((d) => d.label === c && d.group === 'd')) || '';
  const toneCount = chips.length + (customInstruct.trim() ? 1 : 0);

  const { seed: _seed, ...toneParams } = p;
  const curSig = toneSig(chips, customInstruct, toneParams);
  const activePreset: TonePreset | undefined = tonePresets.find((t) => toneSig(t.chips, t.customInstruct, t.params) === curSig);

  const commitPreset = () => {
    if (!presetName.trim()) return;
    const saved = saveTonePreset(presetName);
    if (saved) { setNaming(false); setPresetName(''); }
  };

  const rememberCaret = () => {
    const el = taRef.current;
    if (el) caretRef.current = el.selectionStart;
  };

  const insertTag = (tag: string) => {
    const el = taRef.current;
    // 还聚焦就用实时光标（按钮已阻止抢焦点）；否则退回最近一次记录的位置
    const live = el && document.activeElement === el ? el.selectionStart : -1;
    const remembered = caretRef.current;
    const at = live >= 0
      ? Math.min(live, text.length)
      : remembered >= 0
        ? Math.min(remembered, text.length)
        : text.length;
    const next = text.slice(0, at) + tag + text.slice(at);
    // 成对标签（<strong></strong>）把光标留在中间，别让它跑到闭合标签后面
    const pair = /^<(\w+)><\/\1>$/.exec(tag);
    const caret = pair ? at + pair[1].length + 2 : at + tag.length;
    setText(next);
    caretRef.current = caret;
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
      caretRef.current = caret;
    });
  };

  // the pinned header gets a seam once content slides under it
  useEffect(() => {
    const sc = document.querySelector('.cs-main');
    if (!sc) return;
    const onScroll = () => setStuck(sc.scrollTop > 40);
    sc.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => sc.removeEventListener('scroll', onScroll);
  }, []);

  const nudgeSpeed = (d: number) => {
    const v = Math.min(2, Math.max(0.5, Math.round((p.speed + d) * 100) / 100));
    setSynthParams({ speed: v });
  };

  const rollSeed = () => setSynthParams({ seed: Math.floor(Math.random() * 1e8) });

  const note = generating
    ? genTotal > 1
      ? engine === 'local'
        ? `正在逐句生成 · 第 ${Math.max(1, genDone)}/${genTotal} 句`
        : `正在分段合成 · 第 ${Math.max(1, genDone)}/${genTotal} 段`
      : '正在生成…'
    : text.trim()
      ? 'Ctrl + Enter 立即合成'
      : '先写下要合成的文字';

  return (
    <div className="synth-wrap">
      {/* the primary action lives up here and stays put while the page scrolls:
          it used to sit at the bottom of the text card, so you had to scroll
          past the tone chips before you could press it */}
      <div className={`cs-page-head synth-head ${stuck ? 'stuck' : ''}`}>
        <div className="synth-head-row">
          <div className="synth-head-title">
            <h1 className="cs-h1">
              合成工作台
              <HelpTip
                label="合成工作台：查看说明"
                text="选一个音色，写下要说的内容，点右上角「开始合成」即可（或按 Ctrl + Enter）。语气与插入标记会作为指令交给模型；同一组语气只能选一个。合成参数只作用于本次合成，结果会立刻播放并存入合成历史。"
              />
            </h1>
            <span className="synth-kbd">
              {needsKey ? (
                <>
                  还没有填写 {cloudName} API Key
                  <button className="cs-text sm synth-key-link" onClick={() => setView('settings')}>
                    去设置
                  </button>
                </>
              ) : note}
            </span>
          </div>
          <div className="synth-head-actions">
            <Dropdown
              value={engine}
              ariaLabel="合成引擎"
              options={engineOptions}
              onChange={(v) => setEngine(v as TtsEngineId)}
            />
            <button
              className={`cs-primary lg ${generating ? 'stop' : ''}`}
              disabled={!canGenerate}
              onClick={() => void generate()}
            >
              {generating ? <><Square size={18} />停止</> : <><AudioWaveform size={18} />开始合成</>}
            </button>
          </div>
        </div>
      </div>

      <div className="synth-grid">
        <div className="synth-main">
        {/* ---------- composer ---------- */}
        <section className="synth-card">
          <div className="synth-card-head">
            <span className="synth-card-icon"><Type size={18} /></span>
            <b>文本</b>
            <span className="synth-count">{text.length} 字</span>
            <PolishButton />
          </div>

          <textarea
            ref={taRef}
            className="synth-textarea"
            value={text}
            onChange={(e) => { setText(e.target.value); caretRef.current = e.target.selectionStart; }}
            onSelect={rememberCaret}
            onClick={rememberCaret}
            onKeyUp={rememberCaret}
            onBlur={rememberCaret}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void generate(); }}
            placeholder="输入或粘贴要合成的文字…"
            aria-label="合成文本"
            spellCheck={false}
          />

          {/* polish: panel */}
          <PolishPanel />

          {engine === 'local' ? (
          <>
          <div className="synth-block">
            <div className="synth-block-head">
              <span>语气</span>
              <HelpTip
                label="语气：查看说明"
                text="语气会作为自然语言指令交给模型，同一组内只能选一个，跨组可以叠加。方言走下拉框（模型只训练过这些方言）。「自定义指令」可以再补一句自由描述。调好之后可以用「保存当前」存成命名预设，下次一键套用（预设会连同语速、推理步数等参数一起记住，随机种子除外）。"
              />
              {toneCount > 0 && <span className="synth-count">已选 {toneCount}</span>}
            </div>

            <div className="synth-chip-row synth-preset-row">
              <span className="synth-chip-label">预设</span>
              {naming ? (
                <div className="synth-preset-edit">
                  <input
                    className="synth-input"
                    autoFocus
                    value={presetName}
                    maxLength={40}
                    placeholder="给这组语气起个名字，例如「深夜电台」"
                    aria-label="预设名称"
                    spellCheck={false}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitPreset();
                      if (e.key === 'Escape') { setNaming(false); setPresetName(''); }
                    }}
                  />
                  <button className="cs-tonal sm" disabled={!presetName.trim()} onClick={commitPreset}>
                    <Check size={16} />保存
                  </button>
                  <button className="cs-ghost sm" onClick={() => { setNaming(false); setPresetName(''); }}>
                    取消
                  </button>
                </div>
              ) : (
                <div className="synth-preset-edit">
                  <Dropdown
                    value={activePreset?.id || ''}
                    ariaLabel="语气预设"
                    options={[
                      { value: '', label: tonePresets.length ? '不套用预设' : '还没有保存的预设' },
                      ...tonePresets.map((t) => ({ value: t.id, label: t.name })),
                    ]}
                    onChange={(v) => { if (v) applyTonePreset(v); }}
                  />
                  <button
                    className="cs-ghost sm"
                    onClick={() => { setPresetName(activePreset?.name || ''); setNaming(true); }}
                    title={activePreset ? '以同名覆盖保存' : '保存当前语气与参数'}
                  >
                    <BookmarkPlus size={16} />保存当前
                  </button>
                  {activePreset && (
                    <button
                      className="cs-iconbtn sm"
                      aria-label={`删除预设 ${activePreset.name}`}
                      title="删除这个预设"
                      onClick={() => deleteTonePreset(activePreset.id)}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              )}
            </div>

            {CHIP_GROUPS.map((g) => (
              <div className="synth-chip-row" key={g.id}>
                <span className="synth-chip-label">{g.label}</span>
                {g.kind === 'select' ? (
                  <Dropdown
                    value={dialect}
                    ariaLabel="方言"
                    options={[
                      { value: '', label: '不指定' },
                      ...INSTRUCT_CHIPS.filter((c) => c.group === g.id).map((c) => ({ value: c.label, label: c.label })),
                    ]}
                    onChange={(v) => setGroupChip(g.id, v)}
                  />
                ) : (
                  <div className="synth-chips">
                    {INSTRUCT_CHIPS.filter((c) => c.group === g.id).map((c) => (
                      <button
                        key={c.label}
                        type="button"
                        className={`chip ${chips.includes(c.label) ? 'on' : ''}`}
                        aria-pressed={chips.includes(c.label)}
                        onClick={() => toggleChip(c.label, c.group)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}

            <div className="synth-chip-row synth-free">
              <span className="synth-chip-label">自定义</span>
              <input
                className="synth-input"
                value={customInstruct}
                onChange={(e) => setCustomInstruct(e.target.value)}
                placeholder="例如：像在哄小孩一样温柔一点"
                aria-label="自定义指令"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="synth-block">
            <div className="synth-block-head">
              <span>插入标记</span>
              <HelpTip
                label="插入标记：查看说明"
                text="点一下就会插入到光标处。这些是模型认识的声音事件：breath 换气、laughter 笑、sigh 叹气、cough 咳嗽、noise 杂音、lipsmack 咂嘴；<strong> 包住的字会被加重读音。"
              />
            </div>
            <div className="synth-tags">
              {TAG_INSERTS.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  className="synth-tag"
                  // 不让按钮抢焦点，光标留在文本域里
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertTag(t.tag)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          </>
          ) : (
            <CloudExpression onInsert={insertTag} />
          )}
        </section>

        {/* ---------- per-synthesis parameters ---------- */}
        {engine === 'local' ? (
        <section className="synth-card">
          <div className="synth-card-head">
            <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
            <b>合成参数</b>
            <HelpTip
              label="合成参数：查看说明"
              text="这里的每个值都直接对应后端的一次推理参数，只作用于本次合成。语速是波形级变速；推理步数越高音质越好但更慢；长度上下限限制单句生成的最长/最短时长。"
            />
            <span className={`synth-flag ${synthDirty ? 'on' : ''}`}>
              {synthDirty ? '已调整' : '跟随服务默认'}
            </span>
            <button
              className="cs-text sm synth-reset"
              disabled={!synthDirty}
              onClick={resetSynthParams}
            >
              <RotateCcw size={16} />恢复默认
            </button>
            <button
              className={`fold-btn ${paramsFold ? '' : 'open'}`}
              aria-label={paramsFold ? '展开合成参数' : '折叠合成参数'}
              aria-expanded={!paramsFold}
              onClick={() => setParamsFold(!paramsFold)}
            >
              <ChevronDown size={18} />
            </button>
          </div>

          <Collapse open={!paramsFold}>
            <div className="synth-params">
            <ParamRow label="语速" value={`${p.speed.toFixed(2)}×`} hint="波形级变速，1.00 为原速">
              <div className="synth-speed">
                <button className="synth-step" onClick={() => nudgeSpeed(-0.05)} aria-label="语速调慢" disabled={p.speed <= 0.5}>
                  <Minus size={16} />
                </button>
                <input
                  className="md-slider"
                  type="range"
                  min={0.5} max={2} step={0.05}
                  value={p.speed}
                  aria-label="语速"
                  onChange={(e) => setSynthParams({ speed: Number(e.target.value) })}
                />
                <button className="synth-step" onClick={() => nudgeSpeed(0.05)} aria-label="语速调快" disabled={p.speed >= 2}>
                  <Plus size={16} />
                </button>
              </div>
            </ParamRow>

            <ParamRow
              label="随机种子"
              value={p.seed === null ? '每次随机' : String(p.seed)}
              hint="固定后相同文本与参数可复现同一段音频"
            >
              <div className="synth-seed">
                <input
                  className="synth-input"
                  type="number"
                  min={0}
                  max={99999999}
                  step={1}
                  value={p.seed ?? ''}
                  placeholder="留空 = 每次随机"
                  aria-label="随机种子"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '') { setSynthParams({ seed: null }); return; }
                    const n = Math.max(0, Math.min(99999999, Math.floor(Number(v) || 0)));
                    setSynthParams({ seed: n });
                  }}
                />
                <button className="cs-ghost sm" onClick={rollSeed}>
                  <Dices size={16} />掷一个
                </button>
                {p.seed !== null && (
                  <button className="cs-iconbtn sm" onClick={() => setSynthParams({ seed: null })} aria-label="清除种子" title="清除种子">
                    <X size={16} />
                  </button>
                )}
              </div>
            </ParamRow>

            <button
              className={`synth-disclose ${advOpen ? 'open' : ''}`}
              aria-expanded={advOpen}
              onClick={() => setAdvOpen((v) => !v)}
            >
              <span>高级参数</span>
              <em>
                推理 {p.flowSteps} 步 · Top-K {p.topK} · 长度 {p.minRatio}–{p.maxRatio}× · 切分 {p.sentMinLen} 字
                {p.textFrontend ? '' : ' · 正则化关'}
              </em>
              <ChevronDown size={18} className="synth-disclose-chevron" />
            </button>

            {advOpen && (
              <div className="synth-adv">
                <ParamRow label="推理步数" value={String(p.flowSteps)} hint="流匹配解码步数，越高越精细">
                  <input
                    className="md-slider" type="range" min={4} max={20} step={1}
                    value={p.flowSteps} aria-label="推理步数"
                    onChange={(e) => setSynthParams({ flowSteps: Number(e.target.value) })}
                  />
                </ParamRow>
                <ParamRow label="采样 Top-K" value={String(p.topK)} hint="LLM 每步采样的候选范围">
                  <input
                    className="md-slider" type="range" min={1} max={100} step={1}
                    value={p.topK} aria-label="采样 Top-K"
                    onChange={(e) => setSynthParams({ topK: Number(e.target.value) })}
                  />
                </ParamRow>
                <ParamRow label="长度上限" value={`${p.maxRatio}×`} hint="语音 / 文本 token 最大比">
                  <input
                    className="md-slider" type="range" min={2} max={60} step={1}
                    value={p.maxRatio} aria-label="长度上限"
                    onChange={(e) => setSynthParams({ maxRatio: Number(e.target.value) })}
                  />
                </ParamRow>
                <ParamRow label="长度下限" value={`${p.minRatio}×`} hint="最小比，太低会吞字">
                  <input
                    className="md-slider" type="range" min={1} max={20} step={1}
                    value={p.minRatio} aria-label="长度下限"
                    onChange={(e) => setSynthParams({ minRatio: Number(e.target.value) })}
                  />
                </ParamRow>
                <ParamRow label="切分长度" value={`${p.sentMinLen} 字`} hint="越小首包越快，但语调更碎">
                  <input
                    className="md-slider" type="range" min={6} max={60} step={2}
                    value={p.sentMinLen} aria-label="切分长度"
                    onChange={(e) => setSynthParams({ sentMinLen: Number(e.target.value) })}
                  />
                </ParamRow>
                <div className="synth-adv-switch">
                  <Switch
                    on={p.textFrontend}
                    onChange={(v) => setSynthParams({ textFrontend: v })}
                    label="文本正则化"
                  />
                  <span>
                    <b>文本正则化</b>
                    <em>数字、日期、符号自动转换成读法；关掉后由模型自己猜</em>
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="synth-param-foot">
            <span>只作用于本次合成</span>
            <button className="cs-text sm" onClick={() => setView('stream')}>
              对外接口在「对外服务」
            </button>
          </div>
          </Collapse>
        </section>
        ) : (
          <CloudParams />
        )}
        </div>

        {/* ---------- voice + result ---------- */}
        <div className="synth-aside">
          {engine === 'local' ? (
          <section className="synth-card">
            <div className="synth-card-head">
              <span className="synth-card-icon"><UserRound size={18} /></span>
              <b>音色</b>
              <button className="cs-text sm synth-more" onClick={() => setView('square')}>
                声音广场
              </button>
            </div>
            <div className="synth-voices" role="listbox" aria-label="选择音色">
              {orderedVoices.map((v) => {
                const on = v.id === currentVoiceId;
                return (
                  <button
                    key={v.id}
                    role="option"
                    aria-selected={on}
                    className={`synth-voice ${on ? 'on' : ''}`}
                    onClick={() => selectVoice(v.id)}
                  >
                    <span className="synth-voice-cover" style={coverTint(v.hue)}>
                      <CoverArt name={v.name} hue={v.hue} kind={v.art} />
                    </span>
                    <span className="synth-voice-meta">
                      <b>{v.name}</b>
                      <span>{v.tags.join(' · ') || '自定义音色'}</span>
                    </span>
                    {on && <Check size={18} className="synth-voice-check" />}
                  </button>
                );
              })}
            </div>
          </section>
          ) : (
            <CloudVoicePicker key={engine} />
          )}

          <section className="synth-card">
            <div className="synth-card-head">
              <span className="synth-card-icon"><AudioWaveform size={18} /></span>
              <b>本次结果</b>
              {engine === 'local' ? (
                voice && <span className="synth-count">{voice.name}</span>
              ) : runLabel ? (
                <span className="synth-count">{runLabel}</span>
              ) : (
                <span className="synth-count">
                  {cloudVoiceName(engine, engine === 'volc' ? volcParams.voiceId : aliParams.voice)}
                  {' · '}{engine === 'volc' ? '火山' : '百炼'}
                </span>
              )}
            </div>

            {generating ? (
              <div className="synth-progress">
                <div className={`synth-prog-bar${genTotal > 1 ? '' : ' indet'}`}>
                  <i style={genTotal > 1 ? { width: `${pct}%` } : undefined} />
                </div>
                {/* one sentence is the smallest unit the model has, so short
                    text has no honest percentage - show the clock instead */}
                <span>
                  {genTotal > 1
                    ? `第 ${Math.max(1, genDone)}/${genTotal} ${engine === 'local' ? '句' : '段'} · ${pct}%`
                    : timeLabel}
                </span>
              </div>
            ) : hasAudio ? (
              <div className="synth-result">
                <div className="synth-result-row">
                  <button
                    className="synth-play"
                    onClick={playing || paused ? togglePlay : replay}
                    aria-label={playing && !paused ? '暂停' : '播放'}
                  >
                    {playing && !paused ? <Pause size={20} /> : <Play size={20} />}
                  </button>
                  <div className="cs-wave synth-wave" aria-hidden="true">
                    {waveBars.map((h, i) => {
                      let cls = '';
                      if (playing) cls = i / BARS <= playedRatio ? 'done' : '';
                      else if (hasAudio) cls = 'done';
                      return <i key={i} className={cls} style={{ height: `${Math.round(h * 100)}%` }} />;
                    })}
                  </div>
                  <button className="cs-iconbtn" onClick={downloadWav} aria-label="下载 WAV" title="下载 WAV">
                    <Download size={18} />
                  </button>
                </div>
                <div className="synth-result-meta">
                  <span>{timeLabel}</span>
                  {lastMetrics && <span>时长 {lastMetrics.duration.toFixed(1)} s</span>}
                  {lastMetrics?.rtf != null && <span>RTF {lastMetrics.rtf.toFixed(2)}</span>}
                  {lastRunSeed != null && <span title="本次使用的随机种子">种子 {lastRunSeed}</span>}
                </div>
              </div>
            ) : (
              <p className="synth-empty">
                还没有合成过。写好文字、选好音色，点「开始合成」，结果会出现在这里并存入历史。
              </p>
            )}

            {ignoredTags.length > 0 && (
              <p className="cloud-note">
                云端不支持这些标记，已在合成前去掉：
                {ignoredTags.slice(0, 5).join('、')}
                {ignoredTags.length > 5 ? ` 等 ${ignoredTags.length} 个` : ''}
              </p>
            )}
          </section>

          <button className="synth-service-link" onClick={() => setView('stream')}>
            <span className="synth-card-icon"><Server size={18} /></span>
            <span>
              <b>对外服务</b>
              <span>对外接口、鉴权与接入示例</span>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
