import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, Dices, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useStudio } from '../store';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';
import { Switch } from './Switch';
import { ALI_DEFAULTS, MINIMAX_DEFAULTS, VOLC_DEFAULTS } from '../cloud/engines';
import {
  ALI_LANGUAGE_HINTS, ALI_VOICES, MINIMAX_EMOTIONS, MINIMAX_LANGUAGE_BOOSTS,
  VOLC_LANGUAGES, langLabel,
} from '../cloud/catalog';
import {
  ALI_SAMPLE_RATES, MINIMAX_SAMPLE_RATES, VOLC_SAMPLE_RATES,
} from '../../electron/cloud/contract';
import type { ReplaceRule } from '../types';

function Row({ label, value, hint, children }: {
  label: string; value: string; hint?: string; children: ReactNode;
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

function rateLabel(rate: number): string {
  return `${rate / 1000} kHz`;
}

/**
 * A rules editor whose visible text is local. Committing on every keystroke
 * would round-trip through the sanitizer (which drops half-typed lines) and
 * erase the caret; instead the draft is kept and only valid `from<sep>to`
 * pairs are written to the store. An external reset still syncs it back.
 */
function RulesEditor({ rules, sep, onChange, placeholder, ariaLabel }: {
  rules: ReplaceRule[];
  sep: '/' | '=';
  onChange(rules: ReplaceRule[]): void;
  placeholder: string;
  ariaLabel: string;
}) {
  const toText = (rows: ReplaceRule[]) => rows.map((r) => `${r.from}${sep}${r.to}`).join('\n');
  const parse = (text: string): ReplaceRule[] => {
    const out: ReplaceRule[] = [];
    for (const line of text.split('\n')) {
      const at = line.indexOf(sep);
      if (at <= 0) continue;
      const from = line.slice(0, at).trim();
      const to = line.slice(at + 1).trim();
      if (from && to) out.push({ from: from.slice(0, 200), to: to.slice(0, 200) });
    }
    return out;
  };
  const [draft, setDraft] = useState(() => toText(rules));
  const lastCommitted = useRef(toText(rules));

  useEffect(() => {
    const incoming = toText(rules);
    if (incoming !== lastCommitted.current) {
      lastCommitted.current = incoming;
      setDraft(incoming);
    }
  }, [rules]);

  return (
    <textarea
      className="synth-textarea cloud-rules"
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={false}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const parsed = parse(text);
        lastCommitted.current = toText(parsed);
        onChange(parsed);
      }}
    />
  );
}

type VolcBoolKey =
  | 'fidelityBoost' | 'dialectBoost' | 'similarityBoost' | 'textNormalization'
  | 'markdownFilter' | 'inlineTags' | 'ssml' | 'watermark';

const VOLC_SWITCHES: { key: VolcBoolKey; label: string; note: string }[] = [
  { key: 'fidelityBoost', label: '音质优先', note: '首包稍慢，可用 36 个标签' },
  { key: 'dialectBoost', label: '方言增强', note: '按指令里的方言朗读' },
  { key: 'similarityBoost', label: '复刻音色相似度增强', note: '仅对克隆音色生效' },
  { key: 'textNormalization', label: '文本正则化', note: '数字、日期、符号自动转读法' },
  { key: 'markdownFilter', label: 'Markdown 过滤', note: '先去掉 Markdown 语法再朗读' },
  { key: 'inlineTags', label: '解析情感标签', note: '识别正文里的 [标签]' },
  { key: 'ssml', label: 'SSML 模式', note: '按 SSML 文档合成，禁用内联标签' },
  { key: 'watermark', label: 'AIGC 水印', note: '在音频中嵌入生成标识' },
];

/**
 * 合成参数 — cloud counterpart of the local parameter dialog. The composer
 * keeps a single entry; this modal holds every control and the 高级参数 fold,
 * mirroring the local engine. Each control writes straight to the store, which
 * sanitizes and persists it.
 */
export function CloudParamsModal({ onClose }: { onClose(): void }) {
  const {
    engine, volcParams, aliParams, minimaxParams,
    setVolcParams, resetVolcParams, setAliParams, resetAliParams,
    setMinimaxParams, resetMinimaxParams, setView,
  } = useStudio();
  const isVolc = engine === 'volc';
  const isAli = engine === 'ali';
  const isMinimax = engine === 'minimax';
  const p = isVolc ? volcParams : isAli ? aliParams : minimaxParams;
  const defaults = isVolc ? VOLC_DEFAULTS : isAli ? ALI_DEFAULTS : MINIMAX_DEFAULTS;
  const dirty = JSON.stringify(p) !== JSON.stringify(defaults);
  const [advOpen, setAdvOpen] = useState(false);

  const aliVoice = ALI_VOICES.find((v) => v.id === aliParams.voice);
  // Capability flags are a property of the Ali voice, independent of which
  // engine is selected, so the reset effect cannot fire on an engine switch.
  const aliLangHintSupported = aliParams.model === 'qwen-audio-3.1-tts-flash' && !!aliVoice?.langHints;
  const langHintEnabled = isAli && aliLangHintSupported;
  const aliSsmlSupported = !aliVoice || aliVoice.ssml !== false;

  // aliyun sends language_hints whenever the value is set; clear it only when
  // the Ali model/voice stops supporting it (R11: never on an engine switch).
  useEffect(() => {
    if (!aliLangHintSupported && aliParams.languageHint) setAliParams({ languageHint: '' });
  }, [aliLangHintSupported, aliParams.languageHint, setAliParams]);

  const summary = isVolc
    ? `${volcParams.ssml ? 'SSML' : '内联标签'} · ${volcParams.fidelityBoost ? '音质优先' : '低延迟'} · 句尾静音 ${volcParams.silenceMs} ms · 词典 ${volcParams.pronunciation.length} 条`
    : isAli
      ? `${aliParams.ssml ? 'SSML' : '内联标签'} · 语种提示 ${aliParams.languageHint ? langLabel(aliParams.languageHint) : '关'} · 发音纠正 ${aliParams.pronunciation.length} 条 · 替换 ${aliParams.replace.length} 条`
      : `情绪 ${MINIMAX_EMOTIONS.find((e) => e.value === minimaxParams.emotion)?.label ?? '自动'} · 语种增强 ${MINIMAX_LANGUAGE_BOOSTS.find((l) => l.value === minimaxParams.languageBoost)?.label ?? '自动'}`;

  return (
    <div className="ovl-mask dialog-ovl no-chain" onClick={onClose}>
      <div
        className="params-modal"
        role="dialog"
        aria-modal="true"
        aria-label="合成参数"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
          <b>合成参数</b>
          <HelpTip
            label="合成参数：查看说明"
            text="这些值会随每次云端请求一起发送，只作用于本次合成。云端引擎的采样率决定导出 WAV 的采样率；方言、相似度等开关仅对支持的音色生效。"
          />
          <span className={`synth-flag ${dirty ? 'on' : ''}`}>
            {dirty ? '已调整' : '默认参数'}
          </span>
          <button
            className="cs-text sm synth-reset"
            disabled={!dirty}
            onClick={isVolc ? resetVolcParams : isAli ? resetAliParams : resetMinimaxParams}
          >
            <RotateCcw size={16} />恢复默认
          </button>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="params-modal-body no-chain">
          <div className="synth-params">
          {isVolc ? (
            <>
              <Row label="语速" value={`${volcParams.speed.toFixed(2)}×`} hint="0.50–2.00，1.00 为原速">
                <input
                  className="md-slider" type="range" min={0.5} max={2} step={0.05}
                  value={volcParams.speed} aria-label="语速"
                  onChange={(e) => setVolcParams({ speed: Number(e.target.value) })}
                />
              </Row>
              <Row label="音量" value={`${volcParams.volume.toFixed(2)}×`} hint="0.50–2.00，1.00 为原始音量">
                <input
                  className="md-slider" type="range" min={0.5} max={2} step={0.05}
                  value={volcParams.volume} aria-label="音量"
                  onChange={(e) => setVolcParams({ volume: Number(e.target.value) })}
                />
              </Row>
              <Row label="音调" value={`${volcParams.pitch > 0 ? '+' : ''}${volcParams.pitch}`} hint="半音，负数更低">
                <input
                  className="md-slider" type="range" min={-12} max={12} step={1}
                  value={volcParams.pitch} aria-label="音调"
                  onChange={(e) => setVolcParams({ pitch: Number(e.target.value) })}
                />
              </Row>
              <Row label="语种" value={langLabel(volcParams.languageCode)} hint="自动识别或指定语种 / 方言">
                <Dropdown
                  value={volcParams.languageCode}
                  ariaLabel="语种"
                  options={VOLC_LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
                  onChange={(v) => setVolcParams({ languageCode: v })}
                />
              </Row>
              <Row label="采样率" value={rateLabel(volcParams.sampleRate)} hint="导出 WAV 的采样率">
                <Dropdown
                  value={String(volcParams.sampleRate)}
                  ariaLabel="采样率"
                  options={VOLC_SAMPLE_RATES.map((r) => ({ value: String(r), label: rateLabel(r) }))}
                  onChange={(v) => setVolcParams({ sampleRate: Number(v) })}
                />
              </Row>
            </>
          ) : isAli ? (
            <>
              <Row label="语速" value={`${aliParams.rate.toFixed(2)}×`} hint="0.50–2.00，1.00 为原速">
                <input
                  className="md-slider" type="range" min={0.5} max={2} step={0.05}
                  value={aliParams.rate} aria-label="语速"
                  onChange={(e) => setAliParams({ rate: Number(e.target.value) })}
                />
              </Row>
              <Row label="音调" value={`${aliParams.pitch.toFixed(2)}×`} hint="0.50–2.00，1.00 为原调">
                <input
                  className="md-slider" type="range" min={0.5} max={2} step={0.05}
                  value={aliParams.pitch} aria-label="音调"
                  onChange={(e) => setAliParams({ pitch: Number(e.target.value) })}
                />
              </Row>
              <Row label="音量" value={String(aliParams.volume)} hint="0–100">
                <input
                  className="md-slider" type="range" min={0} max={100} step={1}
                  value={aliParams.volume} aria-label="音量"
                  onChange={(e) => setAliParams({ volume: Number(e.target.value) })}
                />
              </Row>
              <Row label="采样率" value={rateLabel(aliParams.sampleRate)} hint="导出 WAV 的采样率">
                <Dropdown
                  value={String(aliParams.sampleRate)}
                  ariaLabel="采样率"
                  options={ALI_SAMPLE_RATES.map((r) => ({ value: String(r), label: rateLabel(r) }))}
                  onChange={(v) => setAliParams({ sampleRate: Number(v) })}
                />
              </Row>
              <Row
                label="随机种子"
                value={aliParams.seed === null ? '每次随机' : String(aliParams.seed)}
                hint="固定后相同文本与参数可复现同一段音频"
              >
                <div className="synth-seed">
                  <input
                    className="synth-input"
                    type="number"
                    min={0}
                    max={65535}
                    step={1}
                    value={aliParams.seed ?? ''}
                    placeholder="留空 = 每次随机"
                    aria-label="随机种子"
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === '') { setAliParams({ seed: null }); return; }
                      const n = Math.max(0, Math.min(65535, Math.floor(Number(v) || 0)));
                      setAliParams({ seed: n });
                    }}
                  />
                  <button
                    className="cs-ghost sm"
                    onClick={() => setAliParams({ seed: Math.floor(Math.random() * 65536) })}
                  >
                    <Dices size={16} />掷一个
                  </button>
                  {aliParams.seed !== null && (
                    <button
                      className="cs-iconbtn sm"
                      onClick={() => setAliParams({ seed: null })}
                      aria-label="清除种子"
                      title="清除种子"
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
              </Row>
            </>
          ) : (
            <>
              <Row label="语速" value={`${minimaxParams.speed.toFixed(2)}×`} hint="0.50–2.00，1.00 为原速">
                <input
                  className="md-slider" type="range" min={0.5} max={2} step={0.05}
                  value={minimaxParams.speed} aria-label="语速"
                  onChange={(e) => setMinimaxParams({ speed: Number(e.target.value) })}
                />
              </Row>
              <Row label="音量" value={String(minimaxParams.volume)} hint="0–10，10 为原始音量">
                <input
                  className="md-slider" type="range" min={0} max={10} step={1}
                  value={minimaxParams.volume} aria-label="音量"
                  onChange={(e) => setMinimaxParams({ volume: Number(e.target.value) })}
                />
              </Row>
              <Row label="音调" value={`${minimaxParams.pitch > 0 ? '+' : ''}${minimaxParams.pitch}`} hint="半音，负数更低">
                <input
                  className="md-slider" type="range" min={-12} max={12} step={1}
                  value={minimaxParams.pitch} aria-label="音调"
                  onChange={(e) => setMinimaxParams({ pitch: Number(e.target.value) })}
                />
              </Row>
              <Row label="采样率" value={rateLabel(minimaxParams.sampleRate)} hint="导出 WAV 的采样率">
                <Dropdown
                  value={String(minimaxParams.sampleRate)}
                  ariaLabel="采样率"
                  options={MINIMAX_SAMPLE_RATES.map((r) => ({ value: String(r), label: rateLabel(r) }))}
                  onChange={(v) => setMinimaxParams({ sampleRate: Number(v) })}
                />
              </Row>
            </>
          )}

          <button
            className={`synth-disclose ${advOpen ? 'open' : ''}`}
            aria-expanded={advOpen}
            onClick={() => setAdvOpen((v) => !v)}
          >
            <span>高级参数</span>
            <em>{summary}</em>
            <ChevronDown size={18} className="synth-disclose-chevron" />
          </button>

          {advOpen && (
            <div className="synth-adv">
              {isVolc ? (
                <>
                  <div className="cloud-switches">
                    {VOLC_SWITCHES.map((s) => (
                      <div className="synth-adv-switch" key={s.key}>
                        <Switch
                          on={volcParams[s.key]}
                          label={s.label}
                          onChange={(v) => setVolcParams({ [s.key]: v } as Partial<typeof volcParams>)}
                        />
                        <span>
                          <b>{s.label}</b>
                          <em>{s.note}</em>
                        </span>
                      </div>
                    ))}
                  </div>
                  <Row label="句尾静音" value={`${volcParams.silenceMs} ms`} hint="0–30000 ms，追加在最后一句之后">
                    <input
                      className="md-slider" type="range" min={0} max={30000} step={100}
                      value={volcParams.silenceMs} aria-label="句尾静音"
                      onChange={(e) => setVolcParams({ silenceMs: Number(e.target.value) })}
                    />
                  </Row>
                  <Row label="会话 ID" value={volcParams.sessionId ? '自定义' : '每次新会话'} hint="留空时每次合成使用新的会话">
                    <input
                      className="synth-input"
                      value={volcParams.sessionId}
                      onChange={(e) => setVolcParams({ sessionId: e.target.value })}
                      placeholder="留空 = 每次新会话"
                      aria-label="会话 ID"
                      spellCheck={false}
                    />
                  </Row>
                  <Row label="发音词典" value={`${volcParams.pronunciation.length} 条`} hint="每行一条，原文/替换">
                    <RulesEditor
                      rules={volcParams.pronunciation}
                      sep="/"
                      onChange={(rules) => setVolcParams({ pronunciation: rules })}
                      placeholder={'每行一条，原文/替换，例如：\n北京/(bei3)(jing1)'}
                      ariaLabel="发音词典"
                    />
                  </Row>
                </>
              ) : isAli ? (
                <>
                  <Row
                    label="语种提示"
                    value={aliParams.languageHint ? langLabel(aliParams.languageHint) : '不指定'}
                    hint={langHintEnabled ? '帮助模型判断语言，可留空' : '仅 3.1 Flash 且该音色支持语种提示时可用'}
                  >
                    <Dropdown
                      value={aliParams.languageHint}
                      ariaLabel="语种提示"
                      disabled={!langHintEnabled}
                      options={ALI_LANGUAGE_HINTS.map((l) => ({ value: l.code, label: l.label }))}
                      onChange={(v) => setAliParams({ languageHint: v })}
                    />
                  </Row>
                  <div className="cloud-switches">
                    <div className="synth-adv-switch">
                      <Switch
                        on={aliParams.ssml}
                        label="SSML 模式"
                        disabled={!aliSsmlSupported}
                        onChange={(v) => setAliParams({ ssml: v })}
                      />
                      <span>
                        <b>SSML 模式</b>
                        <em>{aliSsmlSupported ? '按 SSML 文档合成，禁用内联标签' : '该音色不支持 SSML'}</em>
                      </span>
                    </div>
                    <div className="synth-adv-switch">
                      <Switch
                        on={aliParams.markdownFilter}
                        label="Markdown 过滤"
                        onChange={(v) => setAliParams({ markdownFilter: v })}
                      />
                      <span>
                        <b>Markdown 过滤</b>
                        <em>先去掉 Markdown 语法再朗读</em>
                      </span>
                    </div>
                  </div>
                  <Row label="发音纠正" value={`${aliParams.pronunciation.length} 条`} hint="每行一条，词=pin1 yin1">
                    <RulesEditor
                      rules={aliParams.pronunciation}
                      sep="="
                      onChange={(rules) => setAliParams({ pronunciation: rules })}
                      placeholder={'每行一条，词=拼音，例如：\n天气=tian1 qi4'}
                      ariaLabel="发音纠正"
                    />
                  </Row>
                  <Row label="文本替换" value={`${aliParams.replace.length} 条`} hint="每行一条，原文=替换">
                    <RulesEditor
                      rules={aliParams.replace}
                      sep="="
                      onChange={(rules) => setAliParams({ replace: rules })}
                      placeholder={'每行一条，原文=替换，例如：\n今天=金天'}
                      ariaLabel="文本替换"
                    />
                  </Row>
                </>
              ) : (
                <>
                  <Row
                    label="情绪"
                    value={MINIMAX_EMOTIONS.find((e) => e.value === minimaxParams.emotion)?.label ?? '自动'}
                    hint="部分音色支持情绪演绎，自动则跟随文本"
                  >
                    <Dropdown
                      value={minimaxParams.emotion}
                      ariaLabel="情绪"
                      options={MINIMAX_EMOTIONS.map((e) => ({ value: e.value, label: e.label }))}
                      onChange={(v) => setMinimaxParams({ emotion: v as typeof minimaxParams.emotion })}
                    />
                  </Row>
                  <Row
                    label="语种增强"
                    value={MINIMAX_LANGUAGE_BOOSTS.find((l) => l.value === minimaxParams.languageBoost)?.label ?? '自动'}
                    hint="指定朗读语言，可提升多语种发音准确度"
                  >
                    <Dropdown
                      value={minimaxParams.languageBoost}
                      ariaLabel="语种增强"
                      options={MINIMAX_LANGUAGE_BOOSTS.map((l) => ({ value: l.value, label: l.label }))}
                      onChange={(v) => setMinimaxParams({ languageBoost: v })}
                    />
                  </Row>
                </>
              )}
            </div>
          )}
          </div>

          <div className="synth-param-foot">
            <span>只作用于本次合成</span>
            <button
              className="cs-text sm"
              onClick={() => { onClose(); setView('settings'); }}
            >
              API Key 在「设置 · 云端服务」
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}