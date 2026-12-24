import { useEffect, useRef, useState } from 'react';
import {
  AudioWaveform, Play, Pause, Square, Download, Type, UserRound, Server,
  SlidersHorizontal, ChevronDown, Dices, Minus, Plus, RotateCcw, X, Wand2, Zap, Mic, Cloud, BookmarkPlus,
  Clock, Copy, Check, ArrowLeftRight, Layers, Loader2, BookOpen,
} from 'lucide-react';
import { useStudio, voicesForEngine } from '../store';
import { CoverArt, coverTint } from '../art';
import { LOCAL_ENGINE_LABELS, TAG_INSERTS, VC_DEFAULTS } from '../types';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';
import { ModalMask } from './ModalMask';
import {
  LOCAL_PROVIDER_IDS, isNativeLongText, isProviderNoRef, isProviderUsable, providerById,
  providerLanguageLabel, providerLanguageOptions, providerName, providerNoRefLabel,
  providerParamDefaults, providerParamsDirty, providerStateText, supportsCapability,
} from '../providers';
import { Switch } from './Switch';
import { CloudExpression } from './CloudExpression';
import { CloudParamsModal } from './CloudParams';
import { LocalEngineParamsModal } from './LocalEngineParams';
import { CloudUnavailable } from './CloudUnavailable';
import { CloudVoicePicker } from './CloudVoicePicker';
import { PolishButton, PolishPanel } from './PolishPanel';
import { DictionaryPreviewModal } from './DictionaryPreviewModal';
import { dictionaryTargetFor } from '../dictionaryRun';
import { ToneEditor } from './ToneEditor';
import { expressionChips, expressionMeta, liveExpressionSignature, normalizePresetEngine, presetSignature } from '../expression';
import { voiceFit, voiceFitTitle } from '../voiceFit';
import { VoicePicker } from './VoicePicker';
import { VcSourceCard } from './VcSourceCard';
import { VcParamsModal } from './VcParamsModal';
import { PronunciationModal } from './PronunciationModal';
import { ServiceModal } from './ServiceModal';
import { CompareModal } from './CompareModal';
import type { SecId } from './StreamSections';
import {
  ALI_DEFAULTS, ENGINE_OPTIONS, MINIMAX_DEFAULTS, VOLC_DEFAULTS,
  canSynthesize, cloudEngineShort, cloudVoiceName,
} from '../cloud/engines';
import { cloudVoiceMeta } from '../cloud/voiceMeta';
import { cloudServiceGate } from '../cloud/service';
import type { TonePreset, TtsEngineId } from '../types';
import { useShallow } from 'zustand/react/shallow';

const BARS = 48;

function fmtStamp(sec: number): string {
  const safe = Math.max(0, sec);
  const min = Math.floor(safe / 60);
  const rem = safe - min * 60;
  return `${String(min).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function ParamRow({ label, value, children }: {
  label: string; value: string; children: React.ReactNode;
}) {
  return (
    <div className="synth-param">
      <div className="synth-param-head">
        <span>{label}</span>
        <b>{value}</b>
      </div>
      {children}
    </div>
  );
}

/**
 * 合成 — the composer as a page of its own.
 *
 * The page is laid out to fit 1280×800 without a page scrollbar. The two
 * pieces that legitimately need more room live elsewhere: the tone editor is
 * its own small window (with a pin), and the synthesis parameters open over
 * the page in a dialog. The voice card only shows the voice in use; the full
 * library opens as a blurred picker.
 */
export function SynthPage() {
  const {
    voices, currentVoiceId,
    text, setText, chips, customInstruct,
    synthParams, synthDirty, setSynthParams, resetSynthParams,
    localStream, setLocalStream,
    status, genProgress, genTotal, genDone, generate, serverOnline, lastRunSeed,
    engine, cloud, setEngine, volcParams, aliParams, minimaxParams, ignoredTags, runLabel,
    cloudCatalogs, loadCloudCatalog,
    waveBars, playedRatio, timeLabel, paused, hasAudio,
    togglePlay, replay, downloadWav, lastMetrics, setView, openSettings, lastRunEngine, saveGeneratedVoice,
    tonePresets, theme,
    synthMode, setSynthMode,
    vcSource, vcUploading, vcParams, setVcParams, runVc,
    lastRunKind, lastTimeline,
    localEngine, localEngines, localEngineSaving, localEngineError,
    localParams, setLocalEngine, inferEngine,
    trainingAssetActive, weightSwitching, openWeightModal, refreshTrainingAssets,
  } = useStudio(useShallow((s) => ({ voices: s.voices, currentVoiceId: s.currentVoiceId, text: s.text, setText: s.setText, chips: s.chips, customInstruct: s.customInstruct, synthParams: s.synthParams, synthDirty: s.synthDirty, setSynthParams: s.setSynthParams, resetSynthParams: s.resetSynthParams, localStream: s.localStream, setLocalStream: s.setLocalStream, status: s.status, genProgress: s.genProgress, genTotal: s.genTotal, genDone: s.genDone, generate: s.generate, serverOnline: s.serverOnline, lastRunSeed: s.lastRunSeed, engine: s.engine, cloud: s.cloud, setEngine: s.setEngine, volcParams: s.volcParams, aliParams: s.aliParams, minimaxParams: s.minimaxParams, ignoredTags: s.ignoredTags, runLabel: s.runLabel, cloudCatalogs: s.cloudCatalogs, loadCloudCatalog: s.loadCloudCatalog, waveBars: s.waveBars, playedRatio: s.playedRatio, timeLabel: s.timeLabel, paused: s.paused, hasAudio: s.hasAudio, togglePlay: s.togglePlay, replay: s.replay, downloadWav: s.downloadWav, lastMetrics: s.lastMetrics, setView: s.setView, openSettings: s.openSettings, lastRunEngine: s.lastRunEngine, saveGeneratedVoice: s.saveGeneratedVoice, tonePresets: s.tonePresets, theme: s.theme, synthMode: s.synthMode, setSynthMode: s.setSynthMode, vcSource: s.vcSource, vcUploading: s.vcUploading, vcParams: s.vcParams, setVcParams: s.setVcParams, runVc: s.runVc, lastRunKind: s.lastRunKind, lastTimeline: s.lastTimeline, localEngine: s.localEngine, localEngines: s.localEngines, localEngineSaving: s.localEngineSaving, localEngineError: s.localEngineError, localParams: s.localParams, setLocalEngine: s.setLocalEngine, inferEngine: s.inferEngine, trainingAssetActive: s.trainingAssetActive, weightSwitching: s.weightSwitching, openWeightModal: s.openWeightModal, refreshTrainingAssets: s.refreshTrainingAssets })));

  const taRef = useRef<HTMLTextAreaElement>(null);
  // caret 位置必须自己记：点按钮会先把焦点抢走，textarea 一失去焦点
  // selectionStart 就归零，于是标记永远落在文字末尾
  const caretRef = useRef(-1);
  const selRef = useRef({ start: 0, end: 0 });
  const pronSelRef = useRef({ start: 0, end: 0 });
  const [pronKind, setPronKind] = useState<'cosyvoice' | 'index25' | null>(null);
  const [pronWord, setPronWord] = useState('');
  const [pronHasSelection, setPronHasSelection] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [advOpen, setAdvOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [toneOpen, setToneOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [cloudParamsOpen, setCloudParamsOpen] = useState(false);
  const [vcParamsOpen, setVcParamsOpen] = useState(false);
  const [serviceOpen, setServiceOpen] = useState(false);
  const [extParamsOpen, setExtParamsOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [dictOpen, setDictOpen] = useState(false);
  const [timelineCopied, setTimelineCopied] = useState(false);
  const [serviceTab, setServiceTab] = useState<SecId>('api');
  const generating = status === 'generating';
  const playing = status === 'playing';
  const isVc = synthMode === 'vc';
  const resultMine = lastRunKind === synthMode;

  const localIsBuiltin = !!providerById(localEngine)?.builtin;
  const localIsWorker = !localIsBuiltin;
  const localHasTone = supportsCapability(localEngine, 'tone');
  const localVcCapable = supportsCapability(localEngine, 'vc');
  const localEngineInfo = localEngines.find((e) => e.id === localEngine);
  const localEngineUsable = engine !== 'local' || isProviderUsable(localEngine, localEngineInfo);
  const weightTrainable = ['cosyvoice', 'gsv5', 'voxcpm'].includes(localEngine);
  const weightActive = trainingAssetActive[localEngine];
  const weightIsTrained = weightActive?.kind === 'trained' || weightActive?.kind === 'partial';
  const weightIsCustom = weightActive?.kind === 'custom';
  const weightShort = weightIsTrained
    ? (weightActive?.name || '已训练')
    : weightIsCustom ? '自定义' : '原始';
  const weightOvLocked = localEngine === 'cosyvoice' && inferEngine.startsWith('ov');
  const weightBusy = !!weightSwitching || localEngineSaving;
  const weightDisabled = generating || weightBusy || !serverOnline || weightOvLocked;
  const weightTitle = weightOvLocked
    ? 'OpenVINO 模式使用固定权重'
    : weightIsTrained
      ? `训练权重：${weightActive?.name || '已训练'}`
      : weightIsCustom
        ? `自定义权重：${weightActive?.detail || ''}`
        : '切换训练权重';
  const activeVoices = engine === 'local' ? voicesForEngine(voices, localEngine) : voices;
  const voice = activeVoices.find((v) => v.id === currentVoiceId) || activeVoices[0];
  const localParameters = localParams[localEngine] || providerParamDefaults(localEngine);
  const voxNoRef = engine === 'local' && isProviderNoRef(localEngine, localParameters);
  const voxNoRefLabel = providerNoRefLabel(localEngine, localParameters);
  const toneMeta = expressionMeta(localEngine);
  const localFit = engine === 'local' && voice && !voxNoRef
    ? voiceFit(voice, localEngine, { voxMode: String(localParameters.mode || '') })
    : null;
  const voiceBlocked = localFit?.status === 'blocked';
  // cloud header: engine picker left of the primary button, plus a key hint
  const cloudProvider = engine === 'volc' || engine === 'ali' || engine === 'minimax' ? engine : null;
  const cloudVoiceIdOf = (e: typeof engine) =>
    (e === 'volc' ? volcParams.voiceId : e === 'ali' ? aliParams.voice : minimaxParams.voiceId);
  const cloudMeta = cloudProvider
    ? cloudVoiceMeta(cloudProvider, cloudVoiceIdOf(cloudProvider))
    : null;
  const cloudVoiceMode = cloudMeta !== null;
  const cloudKeySet = cloudProvider !== null && !!cloud?.secrets[cloudProvider]?.set;
  const cloudCatalog = cloudProvider ? cloudCatalogs[cloudProvider] : undefined;
  const cloudGate = cloudProvider ? cloudServiceGate(cloudProvider, cloud, cloudCatalog) : null;
  const cloudReady = cloudGate?.state === 'ready';
  const cloudParamsDirty = cloudProvider !== null && JSON.stringify(
    engine === 'volc' ? volcParams : engine === 'ali' ? aliParams : minimaxParams,
  ) !== JSON.stringify(
    engine === 'volc' ? VOLC_DEFAULTS : engine === 'ali' ? ALI_DEFAULTS : MINIMAX_DEFAULTS,
  );
  const asrKeySet = !!cloud && (cloud.prefs.asrKeyMode === 'custom'
    ? cloud.secrets.asr.set
    : cloud.secrets.ali.set);
  const needsAsrKey = isVc && cloudProvider !== null && cloudReady && !asrKeySet;
  const canCloudVc = cloudProvider !== null && cloudReady && asrKeySet;
  const canGenerate = (cloudProvider !== null
    ? cloudReady
    : canSynthesize({ engine, serverOnline, cloud }) && localEngineUsable
      && (voxNoRef || (!!voice && !voiceBlocked)))
    && (text.trim().length > 0 || generating);
  const canConvert = engine === 'local'
    ? (localVcCapable && !!vcSource && !vcUploading && serverOnline)
    : (!!vcSource && !vcUploading && canCloudVc);
  const canRun = isVc ? (generating || canConvert) : canGenerate;
  const vcDirty = vcParams.speed !== VC_DEFAULTS.speed
    || vcParams.flowSteps !== VC_DEFAULTS.flowSteps
    || vcParams.seed !== VC_DEFAULTS.seed;
  const desktopOnly = typeof window !== 'undefined' && !window.studio;
  const engineOptions = [
    ...LOCAL_PROVIDER_IDS.map((id) => {
      const info = localEngines.find((e) => e.id === id);
      const ready = isProviderUsable(id, info);
      const st = providerStateText(id, info);
      return {
        value: id,
        label: `本地 · ${providerName(id)}${st ? `（${st}）` : ''}`,
        disabled: !ready,
      };
    }),
    ...ENGINE_OPTIONS.filter((o) => o.id !== 'local').map((o) => ({
      value: o.id as string,
      label: desktopOnly ? `${o.label}（桌面版可用）` : o.label,
    })),
  ];
  const engineValue = engine === 'local' ? localEngine : engine;
  const pickEngine = async (v: string) => {
    if (v === 'volc' || v === 'ali' || v === 'minimax') {
      setEngine(v);
      return;
    }
    const target = v;
    if (engine === 'local') {
      if (target !== localEngine) await setLocalEngine(target);
    } else if (target === localEngine) {
      setEngine('local');
    } else {
      const ok = await setLocalEngine(target);
      if (ok) setEngine('local');
    }
  };
  const extDirty = providerParamsDirty(localEngine, localParameters);
  const extChips = expressionChips(localEngine, localParameters, localEngineInfo?.variant);
  if (localEngine === 'index25' && typeof localEngineInfo?.qwen_emo === 'boolean') {
    extChips.push(localEngineInfo.qwen_emo ? 'Qwen 情感已加载' : 'Qwen 情感未加载');
  }
  const pct = Math.round(genProgress * 100);
  const p = synthParams;
  const toneCount = chips.length + (customInstruct.trim() ? 1 : 0);

  const curSig = liveExpressionSignature(localEngine, {
    chips, customInstruct, synthParams: p, values: localParameters,
  });
  const activePreset: TonePreset | undefined = tonePresets.find(
    (t) => normalizePresetEngine(t.engine) === localEngine && presetSignature(t) === curSig,
  );

  const openService = () => {
    setVoiceOpen(false);
    setToneOpen(false);
    setParamsOpen(false);
    setCloudParamsOpen(false);
    setVcParamsOpen(false);
    setExtParamsOpen(false);
    setCompareOpen(false);
    setServiceOpen(true);
  };

  const openCompare = () => {
    setVoiceOpen(false);
    setToneOpen(false);
    setParamsOpen(false);
    setCloudParamsOpen(false);
    setVcParamsOpen(false);
    setExtParamsOpen(false);
    setServiceOpen(false);
    setCompareOpen(true);
  };

  const openTone = () => { if (localHasTone) setToneOpen(true); else setExtParamsOpen(true); };

  useEffect(() => {
    if (!serverOnline || !weightTrainable) return;
    void refreshTrainingAssets(localEngine);
  }, [serverOnline, localEngine, weightTrainable, refreshTrainingAssets]);

  useEffect(() => {
    if (!cloudProvider || !cloudKeySet || cloudCatalog) return;
    void loadCloudCatalog(cloudProvider);
  }, [cloudProvider, cloudKeySet, cloudCatalog, loadCloudCatalog]);

  useEffect(() => {
    if (!cloudProvider || cloudReady) return;
    setVoiceOpen(false);
    setCloudParamsOpen(false);
  }, [cloudProvider, cloudReady]);

  useEffect(() => {
    if (engine === 'local' && !localVcCapable && synthMode === 'vc') setSynthMode('tts');
  }, [engine, localVcCapable, synthMode, setSynthMode]);

  useEffect(() => {
    if (!isVc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
      if (voiceOpen || toneOpen || paramsOpen || cloudParamsOpen || vcParamsOpen || serviceOpen || extParamsOpen || dictOpen) return;
      e.preventDefault();
      if (!canRun) return;
      void runVc();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isVc, canRun, runVc, voiceOpen, toneOpen, paramsOpen, cloudParamsOpen, vcParamsOpen, serviceOpen, extParamsOpen, dictOpen]);

  const rememberCaret = () => {
    const el = taRef.current;
    if (!el) return;
    caretRef.current = el.selectionStart;
    selRef.current = { start: el.selectionStart, end: el.selectionEnd };
  };

  const openPron = (kind: 'cosyvoice' | 'index25') => {
    const el = taRef.current;
    const start = Math.max(0, Math.min(el ? el.selectionStart : selRef.current.start, text.length));
    const end = Math.max(start, Math.min(el ? el.selectionEnd : selRef.current.end, text.length));
    pronSelRef.current = { start, end };
    setPronHasSelection(end > start);
    setPronWord(kind === 'index25' ? text.slice(start, end).trim() : '');
    setPronKind(kind);
  };

  const applyPron = (annotation: string) => {
    const { start, end } = pronSelRef.current;
    const s0 = Math.min(start, text.length);
    const e0 = Math.max(s0, Math.min(end, text.length));
    const next = text.slice(0, s0) + annotation + text.slice(e0);
    const caret = s0 + annotation.length;
    setText(next);
    caretRef.current = caret;
    selRef.current = { start: caret, end: caret };
    setPronKind(null);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const saveVoice = async () => {
    const name = saveName.trim();
    if (!name) return;
    setSaveBusy(true);
    setSaveError('');
    const res = await saveGeneratedVoice(name, '声音设计');
    setSaveBusy(false);
    if (res.ok) {
      setSaveOpen(false);
      setSaveName('');
    } else {
      setSaveError(res.message || '保存失败');
    }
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

  const nudgeSpeed = (d: number) => {
    const v = Math.min(2, Math.max(0.5, Math.round((p.speed + d) * 100) / 100));
    setSynthParams({ speed: v });
  };

  const rollSeed = () => setSynthParams({ seed: Math.floor(Math.random() * 1e8) });

  const ttsNote = generating
    ? genTotal > 1
      ? engine === 'local'
        ? `正在逐句生成 · 第 ${Math.max(1, genDone)}/${genTotal} 句`
        : `正在分段合成 · 第 ${Math.max(1, genDone)}/${genTotal} 段`
      : '正在生成…'
    : text.trim()
      ? 'Ctrl + Enter 立即合成'
      : '先写下要合成的文字';
  const vcNote = generating
    ? genTotal > 1
      ? `正在逐段转换 · 第 ${Math.max(1, genDone)}/${genTotal} 段`
      : '正在转换…'
    : vcUploading
      ? '正在解析源语音…'
      : vcSource
        ? 'Ctrl + Enter 立即转换'
        : '先添加一段源语音';
  const note = isVc ? vcNote : ttsNote;

  return (
    <div className="synth-wrap">
      <div className="cs-page-head synth-head">
        <div className="synth-head-row">
          <div className="synth-head-title">
            <div className="synth-title-line">
              <h1 className="cs-h1">
                合成工作台
                <HelpTip
                  label="合成工作台：查看说明"
                  text="左上角可以在「文字转语音」和「语音转语音」之间切换。文字转语音：选一个音色，写下内容，点右上角「开始合成」或按 Ctrl + Enter。语音转语音：添加一段源语音，保留它的语气和内容，只把音色换成右侧选中的目标音色；超过 30 秒会自动按静音切段。结果会立刻播放并存入合成历史。"
                />
              </h1>
              <div className="synth-tabs" role="tablist" aria-label="合成方式">
                <button
                  role="tab"
                  aria-selected={!isVc}
                  className={`synth-tab${!isVc ? ' on' : ''}`}
                  disabled={generating}
                  onClick={() => setSynthMode('tts')}
                >
                  <Type size={15} />文字转语音
                </button>
                <button
                  role="tab"
                  aria-selected={isVc}
                  className={`synth-tab${isVc ? ' on' : ''}`}
                  disabled={generating || (engine === 'local' && !localVcCapable)}
                  title={engine === 'local' && !localVcCapable ? `${providerName(localEngine)} 不支持语音转换` : undefined}
                  onClick={() => setSynthMode('vc')}
                >
                  <AudioWaveform size={15} />语音转语音
                </button>
                <HelpTip
                  label="语音转换支持范围：查看说明"
                  text="仅 CosyVoice3 支持语音转换（VC），其他本地模型不支持。"
                />
              </div>
            </div>
            <span className="synth-kbd">
              {engine === 'local' && localIsWorker && localEngineInfo && (!localEngineInfo.installed || localEngineInfo.needs_env) ? (
                <>
                  {localEngineInfo.needs_env
                    ? `${LOCAL_ENGINE_LABELS[localEngine]} 缺少运行环境，下载运行环境后才能合成`
                    : `${LOCAL_ENGINE_LABELS[localEngine]} 尚未安装`}
                  <button className="cs-text sm synth-key-link" onClick={() => openSettings('downloads')}>
                    去下载管理
                  </button>
                </>
              ) : engine === 'local' && localIsWorker && localEngineInfo?.state === 'error' ? (
                <>
                  {LOCAL_ENGINE_LABELS[localEngine]} 启动失败：{localEngineInfo.error || '请检查配置或模型文件'}
                  <button className="cs-text sm synth-key-link" onClick={() => openSettings('downloads')}>
                    去下载管理
                  </button>
                </>
              ) : engine === 'local' && localEngineError ? (
                <>
                  {localEngineError}
                  <button className="cs-text sm synth-key-link" onClick={() => openSettings('downloads')}>
                    去下载管理
                  </button>
                </>
              ) : engine === 'local' && !voice && !voxNoRef ? (
                <>
                  {LOCAL_ENGINE_LABELS[localEngine]} 还没有可用音色
                  <button className="cs-text sm synth-key-link" onClick={() => setView('clone')}>
                    去声音克隆
                  </button>
                </>
              ) : engine === 'local' && voiceBlocked && localFit ? (
                <>
                  {localFit.reason}
                  <button className="cs-text sm synth-key-link" onClick={() => setVoiceOpen(true)}>
                    更换音色
                  </button>
                </>
              ) : cloudGate && cloudGate.state !== 'ready' ? (
                <>
                  {cloudGate.message}
                  {cloudGate.state === 'no-key' ? (
                    <button className="cs-text sm synth-key-link" onClick={() => setView('settings')}>
                      去接入
                    </button>
                  ) : cloudGate.state === 'error' ? (
                    <button
                      className="cs-text sm synth-key-link"
                      onClick={() => void loadCloudCatalog(cloudGate.provider, true)}
                    >
                      重新验证
                    </button>
                  ) : null}
                </>
              ) : needsAsrKey ? (
                <>
                  云端语音转换还需要语音识别 API Key
                  <button className="cs-text sm synth-key-link" onClick={() => setView('settings')}>
                    去设置
                  </button>
                </>
              ) : note}
            </span>
          </div>
          <div className="synth-head-actions">
            {engine === 'local' && weightTrainable && (
              <button
                className={`cs-ghost synth-weight-btn ${weightActive && weightActive.kind !== 'base' ? 'has-weight' : ''}`}
                disabled={weightDisabled}
                title={weightTitle}
                onClick={() => openWeightModal(localEngine)}
              >
                {weightBusy && !generating ? <Loader2 size={16} className="spin" /> : <Layers size={16} />}
                <span>权重</span>
                <em>{weightShort}</em>
              </button>
            )}
            {!isVc && (
              <button
                className="cs-ghost synth-ab-btn"
                disabled={generating || localEngineSaving}
                onClick={openCompare}
              >
                <ArrowLeftRight size={16} />A/B 对比
              </button>
            )}
            <Dropdown
              value={engineValue}
              ariaLabel={isVc ? '转换引擎' : '合成引擎'}
              options={engineOptions}
              disabled={generating || localEngineSaving}
              onChange={(v) => void pickEngine(v)}
            />
            <button
              className={`cs-primary lg ${generating ? 'stop' : ''}`}
              disabled={!canRun}
              onClick={() => (isVc ? void runVc() : void generate())}
            >
              {generating ? (
                <><Square size={18} />停止</>
              ) : isVc ? (
                <><AudioWaveform size={18} />开始转换</>
              ) : (
                <><AudioWaveform size={18} />开始合成</>
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="synth-grid">
        <div className="synth-main">
        {isVc ? <VcSourceCard /> : (
        <>
        {/* ---------- composer ---------- */}
        <section className="synth-card synth-composer">
          <div className="synth-card-head">
            <span className="synth-card-icon"><Type size={18} /></span>
            <b>文本</b>
            <span className="synth-count">{text.length} 字</span>
            {!isVc && dictionaryTargetFor(engine, localEngine) && (
              <button className="cs-ghost sm synth-dict-btn" onClick={() => setDictOpen(true)}>
                <BookOpen size={16} />词典
              </button>
            )}
            <PolishButton />
          </div>

          <textarea
            ref={taRef}
            className="synth-textarea"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              caretRef.current = e.target.selectionStart;
              selRef.current = { start: e.target.selectionStart, end: e.target.selectionStart };
            }}
            onSelect={rememberCaret}
            onClick={rememberCaret}
            onKeyUp={rememberCaret}
            onBlur={rememberCaret}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
              e.preventDefault();
              if (!canRun) return;
              if (isVc) void runVc(); else void generate();
            }}
            placeholder="输入或粘贴要合成的文字…"
            aria-label="合成文本"
            spellCheck={false}
          />

          <PolishPanel />

          {engine === 'local' ? (
            localHasTone ? (
          <>
          <div className="synth-tone">
            <div className="synth-tone-top">
              <span className="synth-card-icon"><Wand2 size={16} /></span>
              <b>语气</b>
              {toneCount > 0 && <span className="synth-count">已选 {toneCount}</span>}
              <span className="synth-tone-spacer" />
              <button className="cs-tonal sm" onClick={openTone}>
                <SlidersHorizontal size={16} />调整语气
              </button>
            </div>
            <div className="synth-tone-chips">
              {chips.length === 0 && !customInstruct.trim() ? (
                <span className="synth-tone-empty">默认语气 · 未添加指令</span>
              ) : (
                <>
                  {chips.map((c) => <span key={c} className="chip on synth-chip-static">{c}</span>)}
                  {customInstruct.trim() && (
                    <span className="chip on synth-chip-static" title={customInstruct}>自定义</span>
                  )}
                </>
              )}
            </div>
            <div className="synth-tone-foot">
              <button className="synth-tone-link" onClick={openTone}>
                {activePreset ? `预设 · ${activePreset.name}` : '未套用预设'}
              </button>
            </div>
          </div>

          <div className="synth-block synth-inserts">
            <div className="synth-block-head">
              <span>插入标记</span>
              <HelpTip
                label="插入标记：查看说明"
                text="点一下就会插入到光标处。这些是模型认识的声音事件：breath 换气、quick_breath 急促换气、laughter 笑、sigh 叹气、cough 咳嗽、noise 杂音、lipsmack 咂嘴、clucking 咂舌、hissing 嘶声、mn 嗯声；<strong> 包住的字会被加重读音。"
              />
              <button className="cs-text sm synth-block-action" onClick={() => openPron('cosyvoice')}>
                <Type size={14} />发音修正
              </button>
            </div>
            <div className="synth-tags">
              {TAG_INSERTS.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  className="synth-tag"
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
            <div className="synth-tone synth-ext">
              <div className="synth-tone-top">
                <span className="synth-card-icon"><Wand2 size={16} /></span>
                <b>{toneMeta.title}</b>
                {extDirty && <span className="synth-count">已调整</span>}
                <span className="synth-tone-spacer" />
                {supportsCapability(localEngine, 'pronunciation_control') && (
                  <button className="cs-ghost sm" onClick={() => openPron(localEngine === 'cosyvoice' ? 'cosyvoice' : 'index25')}>
                    <Type size={16} />发音修正
                  </button>
                )}
                <button className="cs-tonal sm" onClick={() => setExtParamsOpen(true)}>
                  <SlidersHorizontal size={16} />调整参数
                </button>
              </div>
              <div className="synth-tone-chips">
                {extChips.length === 0 ? (
                  <span className="synth-tone-empty">{toneMeta.empty}</span>
                ) : extChips.map((t) => (
                  <span key={t} className="chip synth-chip-static">{t}</span>
                ))}
              </div>
              <div className="synth-tone-foot">
                <button className="synth-tone-link" onClick={openTone}>
                  {activePreset ? `预设 · ${activePreset.name}` : '未套用预设'}
                </button>
              </div>
            </div>
            )
          ) : (
            <CloudExpression onInsert={insertTag} />
          )}
        </section>
        </>
        )}
        </div>

        {/* ---------- voice + result ---------- */}
        <div className="synth-aside">
          <section className="synth-card">
            <div className="synth-card-head">
              <span className="synth-card-icon"><UserRound size={18} /></span>
              <b>{isVc ? '目标音色' : '音色'}</b>
              {cloudVoiceMode && (
                <HelpTip
                  label="云端音色：查看说明"
                  text="当前只显示正在使用的音色。点击音色卡打开完整音色库，可按性别、语种和场景筛选；复刻或设计的音色 ID 可在选择器底部直接填写。"
                />
              )}
            </div>
            {cloudProvider !== null && !cloudReady && cloudGate ? (
              <CloudUnavailable
                provider={cloudProvider}
                state={cloudGate.state}
                message={cloudGate.message}
                detail={cloudGate.detail}
                code={cloudGate.code}
                onSettings={() => setView('settings')}
                onRetry={() => void loadCloudCatalog(cloudProvider, true)}
              />
            ) : voxNoRef ? (
            <div className="synth-current" aria-label="无需参考音色">
              <span className="synth-current-cover" style={coverTint(18)}>
                <CoverArt name={voxNoRefLabel} hue={18} kind="rings" />
              </span>
              <span className="synth-current-meta">
                <b>{voxNoRefLabel.includes('声音设计') ? '声音设计' : '基础 TTS'}</b>
                <span>无需参考音色</span>
              </span>
            </div>
            ) : (
            <>
            <button
              className="synth-current"
              onClick={() => (voice ? setVoiceOpen(true) : setView('clone'))}
              aria-haspopup={voice ? 'dialog' : undefined}
              aria-label={voice ? '选择音色' : '去声音克隆'}
              title={voiceFitTitle(localFit)}
            >
              {cloudVoiceMode && cloudMeta ? (
                <>
                  <span className="synth-current-cover" style={coverTint(cloudMeta.hue)}>
                    <CoverArt name={cloudMeta.name} hue={cloudMeta.hue} kind="rings" />
                  </span>
                  <span className="synth-current-meta">
                    <b>{cloudMeta.name}</b>
                    <span>{cloudMeta.tags}</span>
                  </span>
                  <span className="synth-current-change">
                    更换音色<ChevronDown size={16} />
                  </span>
                </>
              ) : voice ? (
                <>
                  <span className="synth-current-cover" style={coverTint(voice.hue)}>
                    <CoverArt name={voice.name} hue={voice.hue} kind={voice.art} />
                  </span>
                  <span className="synth-current-meta">
                    <b>{voice.name}</b>
                    <span>{voice.tags.join(' · ') || '自定义音色'}</span>
                  </span>
                  <span className="synth-current-change">
                    更换音色<ChevronDown size={16} />
                  </span>
                </>
              ) : (
                <span className="synth-tone-empty">还没有可用音色，点击去声音克隆</span>
              )}
            </button>
            {localFit && (voiceBlocked || localFit.hints.length > 0) && (
              <p className={`synth-voice-fit ${voiceBlocked ? 'bad' : localFit.status === 'warn' ? 'warn' : ''}`}>
                {[...(voiceBlocked ? [localFit.reason] : []), ...localFit.hints].map((part, i) => (
                  <span key={i}>{i > 0 ? ' · ' : ''}{part}</span>
                ))}
              </p>
            )}
            </>
            )}
          </section>

          <section className="synth-card">
            <div className="synth-card-head">
              <span className="synth-card-icon"><AudioWaveform size={18} /></span>
              <b>本次结果</b>
              {isVc ? (
                resultMine && (runLabel || voice) && (
                  <span className="synth-count">{runLabel || voice?.name}</span>
                )
              ) : engine === 'local' ? (
                voxNoRef ? (
                  <span className="synth-count">{voxNoRefLabel}</span>
                ) : voice && (
                  <span className="synth-count">
                    {voice.name}{localIsWorker ? ` · ${LOCAL_ENGINE_LABELS[localEngine]}` : ''}
                  </span>
                )
              ) : runLabel ? (
                <span className="synth-count">{runLabel}</span>
              ) : cloudReady ? (
                <span className="synth-count">
                  {cloudVoiceName(engine, cloudVoiceIdOf(engine))}
                  {' · '}{cloudEngineShort(engine)}
                </span>
              ) : (
                <span className="synth-count">{cloudEngineShort(engine)} · 未接入</span>
              )}
            </div>

            {generating && resultMine ? (
              <div className="synth-progress">
                <div className={`synth-prog-bar${genTotal > 1 ? '' : ' indet'}`}>
                  <i style={genTotal > 1 ? { width: `${pct}%` } : undefined} />
                </div>
                <span>
                  {genTotal > 1
                    ? `第 ${Math.max(1, genDone)}/${genTotal} ${isVc || engine !== 'local' ? '段' : '句'} · ${pct}%`
                    : timeLabel}
                </span>
              </div>
            ) : hasAudio && resultMine ? (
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
                  {!isVc && lastTimeline.length > 0 && (
                    <button
                      className="cs-iconbtn"
                      onClick={() => { setTimelineCopied(false); setTimelineOpen(true); }}
                      aria-label="时间轴"
                      title="时间轴"
                    >
                      <Clock size={18} />
                    </button>
                  )}
                  <button className="cs-iconbtn" onClick={downloadWav} aria-label="下载 WAV" title="下载 WAV">
                    <Download size={18} />
                  </button>
                </div>
                <div className="synth-result-meta">
                  <span>{timeLabel}</span>
                  {isVc && vcSource && <span>{vcSource.segments.length} 段</span>}
                  {lastMetrics && <span>时长 {lastMetrics.duration.toFixed(1)} s</span>}
                  {lastMetrics?.rtf != null && <span>RTF {lastMetrics.rtf.toFixed(2)}</span>}
                  {lastRunSeed != null && <span title="本次使用的随机种子">种子 {lastRunSeed}</span>}
                </div>
                {!isVc && lastRunEngine === 'voxcpm' && hasAudio && (
                  <div className="synth-save-voice">
                    {saveOpen ? (
                      <div className="synth-seed">
                        <input
                          className="synth-input"
                          value={saveName}
                          maxLength={40}
                          placeholder="音色名称"
                          aria-label="音色名称"
                          spellCheck={false}
                          autoFocus
                          onChange={(e) => setSaveName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void saveVoice();
                            if (e.key === 'Escape') { setSaveOpen(false); setSaveError(''); }
                          }}
                        />
                        <button className="cs-tonal sm" disabled={saveBusy || !saveName.trim()} onClick={() => void saveVoice()}>
                          {saveBusy ? '保存中…' : '保存'}
                        </button>
                        <button className="cs-ghost sm" onClick={() => { setSaveOpen(false); setSaveError(''); }}>
                          取消
                        </button>
                      </div>
                    ) : (
                      <button className="cs-ghost sm" onClick={() => { setSaveName(''); setSaveError(''); setSaveOpen(true); }}>
                        <BookmarkPlus size={16} />存为音色
                      </button>
                    )}
                    {saveError && <span className="synth-save-err">{saveError}</span>}
                  </div>
                )}
              </div>
            ) : (
              <p className="synth-empty">
                {lastRunKind && lastRunKind !== synthMode
                  ? lastRunKind === 'tts'
                    ? '最近的文字合成结果在「文字转语音」里，切换过去即可播放和下载。'
                    : '最近的语音转换结果在「语音转语音」里，切换过去即可播放和下载。'
                  : isVc
                    ? '还没有转换过。添加一段源语音、选好目标音色，点「开始转换」，结果会出现在这里并存入历史。'
                    : '还没有合成过。写好文字、选好音色，点「开始合成」，结果会出现在这里并存入历史。'}
              </p>
            )}

            {!isVc && ignoredTags.length > 0 && (
              <p className="cloud-note">
                当前引擎不支持这些标记，已在合成前去掉：
                {ignoredTags.slice(0, 5).join('、')}
                {ignoredTags.length > 5 ? ` 等 ${ignoredTags.length} 个` : ''}
              </p>
            )}
          </section>

          {isVc ? ((cloudProvider === null || cloudReady) ? (
          <section className="synth-quick">
            {cloudProvider !== null && (
              <div className="synth-quick-row">
                <span className="synth-card-icon"><Cloud size={18} /></span>
                <span className="synth-quick-txt">
                  <b>云端语音转换</b>
                  <span>保留内容与停顿，不保留原韵律</span>
                </span>
                <HelpTip
                  label="云端语音转换：查看说明"
                  text="先逐段识别源语音的文字，再用云端音色重新朗读，并按原时间轴拼回停顿。内容与停顿保留；原说话人的音色、情绪和韵律不会保留。每段会产生一次语音识别和一次合成调用，源语音越长调用越多。"
                />
              </div>
            )}
            {engine === 'local' && (
            <>
            <button className="synth-quick-row" onClick={() => setVcParamsOpen(true)}>
              <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
              <span className="synth-quick-txt">
                <b>转换参数</b>
                <span>{vcDirty ? '已调整 · 语速、步数与种子' : '默认 · 语速、步数与种子'}</span>
              </span>
            </button>
            <div className="synth-quick-row">
              <span className="synth-card-icon"><Zap size={18} /></span>
              <span className="synth-quick-txt">
                <b>流式转换</b>
                <span>{vcParams.stream ? '每段转换完就播放' : '全部转换完再播放'}</span>
              </span>
              <HelpTip
                label="流式转换：查看说明"
                text="开启后每转换完一段就立刻传回并播放，长音频的第一段出声更快；关闭后会把所有段转换完再一次性播放。段与段之间会自动做淡入淡出并拼接。"
              />
              <Switch
                on={vcParams.stream}
                onChange={(v) => setVcParams({ stream: v })}
                disabled={generating}
                label="流式转换"
              />
            </div>
            </>
            )}
            <button className="synth-quick-row" onClick={() => setView('clone')}>
              <span className="synth-card-icon"><Mic size={18} /></span>
              <span className="synth-quick-txt">
                <b>声音克隆</b>
                <span>缺少目标音色时，先克隆一个</span>
              </span>
            </button>
          </section>
          ) : null) : engine === 'local' ? (
          <section className="synth-quick">
            <button
              className="synth-quick-row"
              onClick={() => (localHasTone ? setParamsOpen(true) : setExtParamsOpen(true))}
            >
              <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
              <span className="synth-quick-txt">
                <b>合成参数</b>
                <span>
                  {localHasTone
                    ? synthDirty ? '已调整 · 速度、音质与切句' : '默认 · 速度、音质与切句'
                    : `${extDirty || synthDirty ? '已调整' : '默认'} · 参数与随机种子`}
                </span>
              </span>
            </button>
            <button className="synth-quick-row" data-service-entry onClick={openService}>
              <span className="synth-card-icon"><Server size={18} /></span>
              <span className="synth-quick-txt">
                <b>对外服务</b>
                <span>对外接口、鉴权与接入示例</span>
              </span>
            </button>
            <div className="synth-quick-row">
              <span className="synth-card-icon"><Zap size={18} /></span>
              <span className="synth-quick-txt">
                <b>流式合成</b>
                <span>
                  {engine === 'local' && isNativeLongText(localEngine)
                    ? '模型内部连续生成，边生成边返回'
                    : localStream ? '逐句生成，边合成边播放' : '整段合成完再播放'}
                </span>
              </span>
              {engine === 'local' && isNativeLongText(localEngine) ? (
                <HelpTip
                  label="流式合成：查看说明"
                  text="当前模型会在内部连续生成整段语音，并随生成进度分段返回，第一段音频会在整段完成前开始播放；不需要应用层逐句切分。这只影响应用内的本地合成。"
                />
              ) : (
                <>
                  <HelpTip
                    label="流式合成：查看说明"
                    text="开启后模型每生成一句就立刻传回并播放，第一句出声更快；关闭后会把全部文字合成完再一次性播放。这只影响应用内的本地合成，「对外服务」接口的默认行为在那边单独设置。"
                  />
                  <Switch
                    on={localStream}
                    onChange={setLocalStream}
                    disabled={generating}
                    label="流式合成"
                  />
                </>
              )}
            </div>
          </section>
          ) : cloudReady ? (
          <section className="synth-quick">
            <button className="synth-quick-row" onClick={() => setCloudParamsOpen(true)}>
              <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
              <span className="synth-quick-txt">
                <b>合成参数</b>
                <span>{cloudParamsDirty ? '已调整 · 语速、音量与高级参数' : '默认 · 语速、音量与高级参数'}</span>
              </span>
            </button>
          </section>
          ) : null}
        </div>
      </div>

      {voiceOpen && cloudVoiceMode && cloudReady && (
        <CloudVoicePicker onClose={() => setVoiceOpen(false)} />
      )}
      {voiceOpen && !cloudVoiceMode && (
        <VoicePicker onClose={() => setVoiceOpen(false)} />
      )}

      {toneOpen && (
        <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={() => setToneOpen(false)} onClick={() => setToneOpen(false)}>
          <div
            className="tone-modal"
            role="dialog"
            aria-modal="true"
            aria-label={toneMeta.editorTitle}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="synth-card-head">
              <span className="synth-card-icon"><Wand2 size={18} /></span>
              <b>{toneMeta.editorTitle}</b>
              <button className="cs-iconbtn" aria-label="关闭" onClick={() => setToneOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="tone-modal-body no-chain">
              <ToneEditor />
            </div>
          </div>
        </ModalMask>
      )}

      {dictOpen && <DictionaryPreviewModal onClose={() => setDictOpen(false)} />}

      {paramsOpen && (
        <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={() => setParamsOpen(false)} onClick={() => setParamsOpen(false)}>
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
              <button className="cs-iconbtn" aria-label="关闭" onClick={() => setParamsOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="params-modal-body no-chain">
              <div className="synth-params">
                {localEngine === 'cosyvoice' && (
                  <ParamRow label="语种" value={providerLanguageLabel('cosyvoice', p.lang || 'auto')}>
                    <Dropdown
                      value={p.lang || 'auto'}
                      ariaLabel="语种"
                      options={providerLanguageOptions('cosyvoice')}
                      onChange={(v) => setSynthParams({ lang: v })}
                    />
                  </ParamRow>
                )}
                <ParamRow label="语速" value={`${p.speed.toFixed(2)}×`} >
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

                <div className="synth-adv-switch">
                  <Switch
                    on={p.fixedSentenceSeed}
                    onChange={(v) => setSynthParams({ fixedSentenceSeed: v })}
                    label="固定分句种子"
                  />
                  <span>
                    <b>固定分句种子</b>
                  </span>
                </div>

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
                    <ParamRow label="推理步数" value={String(p.flowSteps)} >
                      <input
                        className="md-slider" type="range" min={4} max={20} step={1}
                        value={p.flowSteps} aria-label="推理步数"
                        onChange={(e) => setSynthParams({ flowSteps: Number(e.target.value) })}
                      />
                    </ParamRow>
                    <ParamRow label="采样 Top-K" value={String(p.topK)} >
                      <input
                        className="md-slider" type="range" min={1} max={100} step={1}
                        value={p.topK} aria-label="采样 Top-K"
                        onChange={(e) => setSynthParams({ topK: Number(e.target.value) })}
                      />
                    </ParamRow>
                    <ParamRow label="长度上限" value={`${p.maxRatio}×`} >
                      <input
                        className="md-slider" type="range" min={2} max={60} step={1}
                        value={p.maxRatio} aria-label="长度上限"
                        onChange={(e) => setSynthParams({ maxRatio: Number(e.target.value) })}
                      />
                    </ParamRow>
                    <ParamRow label="长度下限" value={`${p.minRatio}×`} >
                      <input
                        className="md-slider" type="range" min={1} max={20} step={1}
                        value={p.minRatio} aria-label="长度下限"
                        onChange={(e) => setSynthParams({ minRatio: Number(e.target.value) })}
                      />
                    </ParamRow>
                    <ParamRow label="切分长度" value={`${p.sentMinLen} 字`} >
                      <input
                        className="md-slider" type="range" min={6} max={60} step={2}
                        value={p.sentMinLen} aria-label="切分长度"
                        onChange={(e) => setSynthParams({ sentMinLen: Number(e.target.value) })}
                      />
                    </ParamRow>
                    <ParamRow label="句间停顿" value={p.sentencePause > 0 ? `${p.sentencePause.toFixed(2)} s` : '自动'} >
                      <input
                        className="md-slider" type="range" min={0} max={2} step={0.05}
                        value={p.sentencePause} aria-label="句间停顿"
                        onChange={(e) => setSynthParams({ sentencePause: Number(e.target.value) })}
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
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </ModalMask>
      )}

      {cloudParamsOpen && cloudReady && !isVc && cloudProvider !== null && (
        <CloudParamsModal onClose={() => setCloudParamsOpen(false)} />
      )}

      {extParamsOpen && engine === 'local' && !localHasTone && (
        <LocalEngineParamsModal
          engine={localEngine}
          onClose={() => setExtParamsOpen(false)}
        />
      )}

      {vcParamsOpen && isVc && <VcParamsModal onClose={() => setVcParamsOpen(false)} />}

      {pronKind && (
        <PronunciationModal
          kind={pronKind}
          initialWord={pronWord}
          hasSelection={pronHasSelection}
          onApply={applyPron}
          onClose={() => setPronKind(null)}
        />
      )}

      {compareOpen && <CompareModal onClose={() => setCompareOpen(false)} />}

      {timelineOpen && (
        <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={() => setTimelineOpen(false)} onClick={() => setTimelineOpen(false)}>
          <div
            className="params-modal timeline-modal"
            role="dialog"
            aria-modal="true"
            aria-label="时间轴"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="synth-card-head">
              <span className="synth-card-icon"><Clock size={18} /></span>
              <b>时间轴</b>
              <button
                className="cs-ghost sm timeline-copy"
                onClick={() => {
                  const lines = lastTimeline.map((s) => `[${fmtStamp(s.start)} – ${fmtStamp(s.end)}] ${s.text}`);
                  void navigator.clipboard?.writeText(lines.join('\n')).then(() => {
                    setTimelineCopied(true);
                    window.setTimeout(() => setTimelineCopied(false), 1400);
                  }).catch(() => { /* clipboard blocked */ });
                }}
              >
                {timelineCopied ? <Check size={16} /> : <Copy size={16} />}复制
              </button>
              <button className="cs-iconbtn" aria-label="关闭" onClick={() => setTimelineOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="params-modal-body no-chain">
              <div className="timeline-list">
                {lastTimeline.map((s, i) => (
                  <div className="timeline-row" key={`${s.index}-${i}`}>
                    <span className="timeline-time">{fmtStamp(s.start)} – {fmtStamp(s.end)}</span>
                    <span className="timeline-text">{s.text}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </ModalMask>
      )}

      {serviceOpen && (
        <ServiceModal
          tab={serviceTab}
          onTab={setServiceTab}
          onClose={() => setServiceOpen(false)}
        />
      )}
    </div>
  );
}
