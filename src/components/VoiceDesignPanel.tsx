import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines, Check, CircleCheck, Loader2, RefreshCw, Sparkles, Square, TriangleAlert,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useStudio } from '../store';
import * as api from '../api';
import type { AliModel, Voice } from '../types';
import type { CloudVoiceRecord } from '../cloud/cloudVoices';
import { cloudEngineShort } from '../cloud/engines';
import { buildTtsPlan, describeGenerationError, runTtsPlan } from '../generation/executor';
import {
  providerName, providerParamDefaults, providerPromptMaxSeconds, providerPromptMinSeconds,
} from '../providers';
import { decodeMono, toWavFile } from '../wav';
import {
  ALI_DESIGN_DEFAULT_MODEL, ALI_DESIGN_MODELS, designBinding, designCloudRecord, designOrigin,
  designSaveEngine, isAliDesignModel, type DesignEngineId, type DesignEngineOption,
} from '../voiceDesign';
import { Dropdown } from './Dropdown';

const ALI_PROMPT_MAX = 500;
const ALI_PREVIEW_MIN = 15;
const ALI_PREVIEW_MAX = 200;
const VOX_PROMPT_MAX = 200;
const MM_PROMPT_MAX = 500;
const MM_PREVIEW_MAX = 500;

interface DesignPreview {
  engine: DesignEngineId;
  model?: string;
  voiceId?: string;
  blob: Blob;
  prompt: string;
  previewText: string;
  durationSec: number;
  notice?: string;
}

interface SavedDesign {
  voiceId: string;
  name: string;
  rec?: CloudVoiceRecord;
}

interface Props {
  options: DesignEngineOption[];
  preferredEngine?: DesignEngineId;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : '生成失败';
}

function cloudFailure(message: string, detail?: string): string {
  if (!detail || detail === message) return message;
  return `${message}（${detail}）`;
}

function blobMime(format: string): string {
  const f = format.toLowerCase();
  if (f === 'mp3') return 'audio/mpeg';
  if (f === 'wav') return 'audio/wav';
  return '';
}

export function VoiceDesignPanel({ options, preferredEngine }: Props) {
  const {
    aliParams, refreshVoices, selectVoice, setView, rememberCloudVoice, useCloudVoice, openSettings,
  } = useStudio(useShallow((s) => ({
    aliParams: s.aliParams,
    refreshVoices: s.refreshVoices,
    selectVoice: s.selectVoice,
    setView: s.setView,
    rememberCloudVoice: s.rememberCloudVoice,
    useCloudVoice: s.useCloudVoice,
    openSettings: s.openSettings,
  })));

  const optionKey = options.map((o) => o.id).join(',');
  const initialEngine = (): DesignEngineId => {
    if (preferredEngine && options.some((o) => o.id === preferredEngine)) return preferredEngine;
    return options[0]?.id || 'voxcpm';
  };
  const [engine, setEngine] = useState<DesignEngineId>(initialEngine);

  const [voxPrompt, setVoxPrompt] = useState('');
  const [voxText, setVoxText] = useState('');
  const [aliModel, setAliModel] = useState<AliModel>(() => (
    isAliDesignModel(aliParams.model) ? aliParams.model : ALI_DESIGN_DEFAULT_MODEL
  ));
  const [aliPrompt, setAliPrompt] = useState('');
  const [aliText, setAliText] = useState('');
  const [mmPrompt, setMmPrompt] = useState('');
  const [mmText, setMmText] = useState('');

  const [busy, setBusy] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [error, setError] = useState('');
  const [setup, setSetup] = useState(false);
  const [preview, setPreview] = useState<DesignPreview | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [saveName, setSaveName] = useState('');
  const [saveTags, setSaveTags] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState<SavedDesign | null>(null);

  const runSeqRef = useRef(0);
  const voxHandleRef = useRef<{ cancel(): void } | null>(null);
  const designReqRef = useRef<string | null>(null);
  const designKindRef = useRef<'ali' | 'minimax' | null>(null);

  const cancelDesignRequest = () => {
    const reqId = designReqRef.current;
    const kind = designKindRef.current;
    designReqRef.current = null;
    designKindRef.current = null;
    const bridge = window.studio?.cloud;
    if (!reqId || !bridge) return;
    if (kind === 'ali' && typeof bridge.aliDesignCancel === 'function') {
      void bridge.aliDesignCancel(reqId).catch(() => {});
    }
    if (kind === 'minimax' && typeof bridge.minimaxDesignCancel === 'function') {
      void bridge.minimaxDesignCancel(reqId).catch(() => {});
    }
  };

  useEffect(() => {
    if (!options.some((o) => o.id === engine)) {
      const next = options[0]?.id;
      if (next) {
        setEngine(next);
        setPreview(null);
        setSaved(null);
        setError('');
      }
    }
  }, [optionKey, engine, options]);

  useEffect(() => {
    if (!preview) { setAudioUrl(null); return; }
    const url = URL.createObjectURL(preview.blob);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [preview]);

  useEffect(() => () => {
    runSeqRef.current += 1;
    voxHandleRef.current?.cancel();
    voxHandleRef.current = null;
    cancelDesignRequest();
  }, []);

  const clearPreview = () => {
    setPreview(null);
    setSaved(null);
    setSaveError('');
    setError('');
    setSetup(false);
  };

  const chooseEngine = (next: DesignEngineId) => {
    if (busy || saving || next === engine) return;
    setEngine(next);
    clearPreview();
  };

  const onInput = (setter: (v: string) => void) => (value: string) => {
    setter(value);
    if (preview && !busy && !saving) {
      setPreview(null);
      setSaved(null);
      setSaveError('');
    }
  };

  const cancelDesign = () => {
    if (!busy && !saving) return;
    runSeqRef.current += 1;
    voxHandleRef.current?.cancel();
    voxHandleRef.current = null;
    cancelDesignRequest();
    setBusy(false);
    setBusyText('');
  };

  const previewVox = async () => {
    const prompt = voxPrompt.trim();
    const text = voxText.trim();
    if (!prompt) { setError('请填写音色描述'); return; }
    if (!text) { setError('请填写试听文本'); return; }
    const seq = ++runSeqRef.current;
    setError('');
    setSaved(null);
    setSaveError('');
    setPreview(null);
    setBusy(true);
    setBusyText('VoxCPM2 正在生成预览…');
    try {
      const st = useStudio.getState();
      const plan = buildTtsPlan({
        engine: 'local',
        localEngine: 'voxcpm',
        text,
        voice: null,
        synthParams: { ...st.synthParams, seed: null },
        localParams: { ...providerParamDefaults('voxcpm'), mode: 'design', style: prompt },
        chips: [],
        customInstruct: '',
        localStream: false,
        cloudParams: {},
      });
      const handle = runTtsPlan(plan);
      voxHandleRef.current = handle;
      const result = await handle.promise;
      if (seq !== runSeqRef.current) return;
      const durationSec = result.sampleRate > 0
        ? result.chunks.reduce((sum, chunk) => sum + chunk.length, 0) / result.sampleRate
        : 0;
      setPreview({
        engine: 'voxcpm',
        model: 'VoxCPM2',
        blob: result.blob,
        prompt,
        previewText: text,
        durationSec,
      });
    } catch (err) {
      if (seq !== runSeqRef.current) return;
      const msg = describeGenerationError(err);
      setError(msg === '已取消' ? '' : msg);
    } finally {
      if (seq === runSeqRef.current) {
        voxHandleRef.current = null;
        setBusy(false);
        setBusyText('');
      }
    }
  };

  const previewAli = async () => {
    const prompt = aliPrompt.trim();
    const text = aliText.trim();
    if (!isAliDesignModel(aliModel)) { setError('请选择支持声音设计的百炼模型'); return; }
    if (!prompt) { setError('请填写声音描述'); return; }
    if (prompt.length > ALI_PROMPT_MAX) { setError(`声音描述最多 ${ALI_PROMPT_MAX} 字`); return; }
    if (text.length < ALI_PREVIEW_MIN || text.length > ALI_PREVIEW_MAX) {
      setError(`试听文本需要 ${ALI_PREVIEW_MIN}–${ALI_PREVIEW_MAX} 字`);
      return;
    }
    const bridge = window.studio?.cloud;
    if (!bridge || typeof bridge.aliDesign !== 'function') {
      setError('需要在桌面版中使用云端声音设计');
      return;
    }
    const reqId = `design_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const seq = ++runSeqRef.current;
    designReqRef.current = reqId;
    designKindRef.current = 'ali';
    setError('');
    setSetup(false);
    setSaved(null);
    setSaveError('');
    setPreview(null);
    setBusy(true);
    setBusyText('百炼正在设计声音…');
    try {
      const hasCjk = /[\u3040-\u30ff\u4e00-\u9fff]/.test(text);
      const res = await bridge.aliDesign({
        reqId,
        targetModel: aliModel,
        voicePrompt: prompt,
        previewText: text,
        languageHints: hasCjk ? ['zh'] : ['en'],
        sampleRate: 24000,
        responseFormat: 'wav',
      });
      if (seq !== runSeqRef.current) return;
      if (!res.ok) {
        setError(cloudFailure(res.message, res.detail));
        setSetup(res.code === 'no_key');
        return;
      }
      const mime = blobMime(res.previewFormat || 'wav');
      if (!mime) {
        setError(`云端返回了不支持的音频格式：${res.previewFormat || '未知'}`);
        return;
      }
      if (!res.previewAudio || res.previewAudio.length === 0) {
        setError('云端没有返回试听音频');
        return;
      }
      const blob = new Blob([res.previewAudio as unknown as BlobPart], { type: mime });
      let durationSec = 0;
      try {
        const decoded = await decodeMono(blob);
        durationSec = decoded.rate > 0 ? decoded.samples.length / decoded.rate : 0;
      } catch {
        if (seq !== runSeqRef.current) return;
        setError('试听音频无法读取，请重新生成');
        return;
      }
      if (seq !== runSeqRef.current) return;
      setPreview({
        engine: 'ali',
        model: aliModel,
        voiceId: res.voiceId,
        blob,
        prompt,
        previewText: text,
        durationSec,
        ...(res.status && res.status !== 'OK' ? { notice: res.message || res.status } : {}),
      });
    } catch (err) {
      if (seq !== runSeqRef.current) return;
      setError(errorText(err));
    } finally {
      if (seq === runSeqRef.current) {
        designReqRef.current = null;
        designKindRef.current = null;
        setBusy(false);
        setBusyText('');
      }
    }
  };

  const previewMinimax = async () => {
    const prompt = mmPrompt.trim();
    const text = mmText.trim();
    if (!prompt) { setError('请填写声音描述'); return; }
    if (prompt.length > MM_PROMPT_MAX) { setError(`声音描述最多 ${MM_PROMPT_MAX} 字`); return; }
    if (!text) { setError('请填写试听文本'); return; }
    if (text.length > MM_PREVIEW_MAX) { setError(`试听文本最多 ${MM_PREVIEW_MAX} 字`); return; }
    const bridge = window.studio?.cloud;
    if (!bridge || typeof bridge.minimaxDesign !== 'function') {
      setError('需要在桌面版中使用云端声音设计');
      return;
    }
    const reqId = `mmdesign_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const seq = ++runSeqRef.current;
    designReqRef.current = reqId;
    designKindRef.current = 'minimax';
    setError('');
    setSetup(false);
    setSaved(null);
    setSaveError('');
    setPreview(null);
    setBusy(true);
    setBusyText('MiniMax 正在设计声音…');
    try {
      const res = await bridge.minimaxDesign({ reqId, prompt, previewText: text });
      if (seq !== runSeqRef.current) return;
      if (!res.ok) {
        setError(cloudFailure(res.message, res.detail));
        setSetup(res.code === 'no_key');
        return;
      }
      const mime = blobMime(res.previewFormat || 'wav');
      if (!mime) {
        setError(`云端返回了不支持的音频格式：${res.previewFormat || '未知'}`);
        return;
      }
      if (!res.previewAudio || res.previewAudio.length === 0) {
        setError('云端没有返回试听音频');
        return;
      }
      const blob = new Blob([res.previewAudio as unknown as BlobPart], { type: mime });
      let durationSec = 0;
      try {
        const decoded = await decodeMono(blob);
        durationSec = decoded.rate > 0 ? decoded.samples.length / decoded.rate : 0;
      } catch {
        if (seq !== runSeqRef.current) return;
        setError('试听音频无法读取，请重新生成');
        return;
      }
      if (seq !== runSeqRef.current) return;
      setPreview({
        engine: 'minimax',
        voiceId: res.voiceId,
        blob,
        prompt,
        previewText: text,
        durationSec,
      });
    } catch (err) {
      if (seq !== runSeqRef.current) return;
      setError(errorText(err));
    } finally {
      if (seq === runSeqRef.current) {
        designReqRef.current = null;
        designKindRef.current = null;
        setBusy(false);
        setBusyText('');
      }
    }
  };

  const previewDesign = async () => {
    if (busy || saving) return;
    if (engine === 'voxcpm') await previewVox();
    else if (engine === 'ali') await previewAli();
    else if (engine === 'minimax') await previewMinimax();
  };

  const saveEngine = designSaveEngine(preview?.engine || engine);
  const maxSave = providerPromptMaxSeconds(saveEngine);
  const minSave = Math.max(2, providerPromptMinSeconds(saveEngine) || 0);
  const durationIssue = preview
    ? (preview.durationSec > maxSave + 0.05
      ? `试听 ${preview.durationSec.toFixed(1)} 秒，超过 ${providerName(saveEngine)} 上限 ${maxSave} 秒，请缩短试听文本后重新生成`
      : preview.durationSec < minSave - 0.05
        ? `试听 ${preview.durationSec.toFixed(1)} 秒，低于 ${providerName(saveEngine)} 下限 ${minSave} 秒，请增加试听文本后重新生成`
        : '')
    : '';

  const saveDesign = async () => {
    if (!preview || saving || saved) return;
    const name = saveName.trim();
    if (!name) { setSaveError('请填写音色名称'); return; }
    if (durationIssue) { setSaveError(durationIssue); return; }
    setSaving(true);
    setSaveError('');
    setError('');
    let localVoice: Voice | null = null;
    try {
      const raw = new File([preview.blob], `design-${preview.engine}`, { type: preview.blob.type || 'audio/wav' });
      const wav = await toWavFile(raw, 24000);
      const origin = designOrigin({
        engine: preview.engine,
        model: preview.engine === 'ali' ? preview.model : undefined,
        prompt: preview.prompt,
        previewText: preview.previewText,
      });
      localVoice = await api.cloneVoice(
        wav,
        preview.previewText,
        name,
        saveTags.trim(),
        saveEngine,
        'auto',
        origin as unknown as Record<string, unknown>,
      );
      await refreshVoices();
      selectVoice(localVoice.id);
      const binding = designBinding(preview.engine, preview.voiceId, preview.model);
      if (binding) {
        await api.updateVoice(localVoice.id, { bindings: { ...(localVoice.bindings || {}), ...binding } });
      }
      const rec = designCloudRecord(preview.engine, preview.voiceId, name, preview.model) || undefined;
      if (rec) rememberCloudVoice(rec);
      setSaved({ voiceId: localVoice.id, name, ...(rec ? { rec } : {}) });
    } catch (err) {
      if (localVoice) {
        setSaved({ voiceId: localVoice.id, name });
        setSaveError(`已保存为普通声音，但引擎绑定未完成：${errorText(err)}`);
      } else {
        setSaveError(errorText(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const goSynth = () => {
    if (!saved) return;
    if (saved.rec) {
      useCloudVoice(saved.rec);
    } else {
      selectVoice(saved.voiceId);
    }
    setView('synth');
  };

  const activeOption = options.find((o) => o.id === engine);
  const aliChoices = useMemo(
    () => ALI_DESIGN_MODELS.map((m) => ({ value: m.id, label: m.label })),
    [],
  );
  const isCloud = engine === 'ali' || engine === 'minimax';
  const cloudShort = isCloud ? cloudEngineShort(engine as 'ali' | 'minimax') : '';
  const fieldsDisabled = busy || saving;

  return (
    <div className="design-wrap">
      <div className="clone-grid design-grid">
        <div className="clone-card design-card">
          <h3><Sparkles size={18} />声音设计</h3>
          <div className="clone-providers design-engines" role="tablist" aria-label="声音设计引擎">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                role="tab"
                aria-selected={engine === o.id}
                className={`clone-provider ${engine === o.id ? 'on' : ''}`}
                disabled={fieldsDisabled}
                onClick={() => chooseEngine(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>

          {engine === 'voxcpm' && (
            <>
              <div className="clone-field">
                <label htmlFor="design-vox-prompt">
                  音色描述
                  <span className="design-count">{voxPrompt.length}/{VOX_PROMPT_MAX}</span>
                </label>
                <textarea
                  id="design-vox-prompt"
                  value={voxPrompt}
                  maxLength={VOX_PROMPT_MAX}
                  disabled={fieldsDisabled}
                  placeholder="例如：温柔的女声，语速稍慢，带一点笑意"
                  onChange={(e) => onInput(setVoxPrompt)(e.target.value)}
                />
              </div>
              <div className="clone-field">
                <label htmlFor="design-vox-text">
                  试听文本
                  <span className="design-count">{voxText.length}</span>
                </label>
                <textarea
                  id="design-vox-text"
                  value={voxText}
                  maxLength={200}
                  disabled={fieldsDisabled}
                  placeholder="用于生成试听音频的文字"
                  onChange={(e) => onInput(setVoxText)(e.target.value)}
                />
              </div>
            </>
          )}

          {engine === 'ali' && (
            <>
              <div className="clone-field">
                <label>目标模型</label>
                <Dropdown
                  value={aliModel}
                  ariaLabel="百炼声音设计目标模型"
                  options={aliChoices}
                  onChange={(v) => {
                    if (!isAliDesignModel(v)) return;
                    setAliModel(v);
                    if (preview && !fieldsDisabled) {
                      setPreview(null);
                      setSaved(null);
                      setSaveError('');
                    }
                  }}
                />
              </div>
              <div className="clone-field">
                <label htmlFor="design-ali-prompt">
                  声音描述
                  <span className="design-count">{aliPrompt.length}/{ALI_PROMPT_MAX}</span>
                </label>
                <textarea
                  id="design-ali-prompt"
                  value={aliPrompt}
                  maxLength={ALI_PROMPT_MAX}
                  disabled={fieldsDisabled}
                  placeholder="例如：温柔的女声，语速稍慢，带一点笑意"
                  onChange={(e) => onInput(setAliPrompt)(e.target.value)}
                />
              </div>
              <div className="clone-field">
                <label htmlFor="design-ali-text">
                  试听文本
                  <span className="design-count">{aliText.length}/{ALI_PREVIEW_MAX}</span>
                </label>
                <textarea
                  id="design-ali-text"
                  value={aliText}
                  maxLength={ALI_PREVIEW_MAX}
                  disabled={fieldsDisabled}
                  placeholder={`${ALI_PREVIEW_MIN}–${ALI_PREVIEW_MAX} 字，用于生成试听音频`}
                  onChange={(e) => onInput(setAliText)(e.target.value)}
                />
              </div>
            </>
          )}

          {engine === 'minimax' && (
            <>
              <div className="clone-field">
                <label htmlFor="design-mm-prompt">
                  声音描述
                  <span className="design-count">{mmPrompt.length}/{MM_PROMPT_MAX}</span>
                </label>
                <textarea
                  id="design-mm-prompt"
                  value={mmPrompt}
                  maxLength={MM_PROMPT_MAX}
                  disabled={fieldsDisabled}
                  placeholder="例如：温柔的女声，语速稍慢，带一点笑意"
                  onChange={(e) => onInput(setMmPrompt)(e.target.value)}
                />
              </div>
              <div className="clone-field">
                <label htmlFor="design-mm-text">
                  试听文本
                  <span className="design-count">{mmText.length}/{MM_PREVIEW_MAX}</span>
                </label>
                <textarea
                  id="design-mm-text"
                  value={mmText}
                  maxLength={MM_PREVIEW_MAX}
                  disabled={fieldsDisabled}
                  placeholder="用于生成试听音频的文字"
                  onChange={(e) => onInput(setMmText)(e.target.value)}
                />
              </div>
            </>
          )}

          {error && (
            <p className="clone-msg err">
              <TriangleAlert size={18} />
              <span>{error}</span>
              {setup && (
                <button className="cs-text" onClick={() => openSettings('cloud')}>去设置</button>
              )}
            </p>
          )}

          <div className="clone-actions">
            {busy ? (
              <button type="button" className="cs-tonal" onClick={cancelDesign}>
                <Square size={18} />取消
              </button>
            ) : (
              <button
                type="button"
                className="cs-primary"
                disabled={fieldsDisabled || !activeOption}
                onClick={() => void previewDesign()}
              >
                <Sparkles size={18} />生成预览
              </button>
            )}
          </div>
        </div>

        <div className="clone-card design-card">
          <h3><AudioLines size={18} />试听与保存</h3>
          {busy && (
            <p className="clone-msg design-busy">
              <Loader2 size={18} className="spin" />
              <span>{busyText || '正在生成预览…'}</span>
            </p>
          )}
          {!preview ? (
            !busy && <p className="clone-asr-hint">生成预览后可在这里试听并保存为普通声音</p>
          ) : (
            <>
              <audio className="clone-audio-preview design-audio" controls src={audioUrl || undefined} />
              <div className="design-meta">
                <span className="cs-tag">{preview.engine === 'voxcpm' ? 'VoxCPM2' : `${cloudShort}${preview.model ? ` · ${preview.model}` : ''}`}</span>
                <span>{preview.durationSec.toFixed(1)} 秒</span>
                {preview.voiceId && <span className="design-voice-id">{preview.voiceId}</span>}
                {preview.notice && <span>{preview.notice}</span>}
              </div>
              {durationIssue && (
                <p className="clone-msg err design-save-err">
                  <TriangleAlert size={18} /><span>{durationIssue}</span>
                </p>
              )}
              <div className="clone-field">
                <label htmlFor="design-save-name">音色名称</label>
                <input
                  id="design-save-name"
                  type="text"
                  value={saveName}
                  maxLength={40}
                  disabled={saving || !!saved}
                  placeholder="例如：温柔旁白"
                  onChange={(e) => setSaveName(e.target.value)}
                />
              </div>
              <div className="clone-field">
                <label htmlFor="design-save-tags">标签（可选）</label>
                <input
                  id="design-save-tags"
                  type="text"
                  value={saveTags}
                  maxLength={80}
                  disabled={saving || !!saved}
                  placeholder="例如：旁白 温柔"
                  onChange={(e) => setSaveTags(e.target.value)}
                />
              </div>
              {saveError && (
                <p className="clone-msg err">
                  <TriangleAlert size={18} /><span>{saveError}</span>
                </p>
              )}
              {saved ? (
                <p className="clone-msg ok">
                  <CircleCheck size={18} />
                  <span>已保存为普通声音</span>
                  <button type="button" className="cs-text" onClick={goSynth}>去合成</button>
                </p>
              ) : null}
              <div className="clone-actions design-save-actions">
                <button
                  type="button"
                  className="cs-ghost"
                  disabled={saving}
                  onClick={() => { clearPreview(); }}
                >
                  <RefreshCw size={16} />重新设计
                </button>
                {!saved && (
                  <button
                    type="button"
                    className="cs-primary"
                    disabled={saving || !!durationIssue || !saveName.trim()}
                    onClick={() => void saveDesign()}
                  >
                    {saving
                      ? <><Loader2 size={18} className="spin" />保存中…</>
                      : <><Check size={18} />保存为普通声音</>}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
