import { useEffect, useRef, useState } from 'react';
import { Upload, Mic, Square, Check, CircleCheck, TriangleAlert, Loader2, Sparkles } from 'lucide-react';
import { useStudio } from '../store';
import * as api from '../api';
import { decodeMono, encodeWav, toWavFile, trimWavFile } from '../wav';
import { measureAudio } from '../audioQuality';
import type { AudioQuality } from '../audioQuality';
import { ALI_MODELS } from '../cloud/catalog';
import { cloudEngineShort } from '../cloud/engines';
import type { CloudVoiceRecord } from '../cloud/cloudVoices';
import type { AliModel, CloudEngineId } from '../types';
import {
  isProviderUsable, providerLanguageOptions, providerName, providerPromptMaxSeconds,
  providerPromptMinSeconds, providerRequiresPromptText, providerUsesPromptLang, supportsCapability,
} from '../providers';
import {
  decideClipTranscript, normalizeClipRange, sliceMonoSamples,
} from '../refClip';
import type { TimeRange } from '../refClip';
import { HelpTip } from './HelpTip';
import { CloneQualityChecks } from './CloneQualityChecks';
import { RefClipEditor } from './RefClipEditor';
import { Dropdown } from './Dropdown';
import { CloudUnavailable } from './CloudUnavailable';
import { VoiceDesignPanel } from './VoiceDesignPanel';
import { designEngineOptions } from '../voiceDesign';
import type { DesignEngineId } from '../voiceDesign';
import { cloudProviderName } from '../cloud/service';
import { useShallow } from 'zustand/react/shallow';

/** Clone endpoint reads at most 30 s; ASR matches the selected clip. */
const ASR_SECONDS = 30;
/** Every cloud provider accepts this window; the sample is trimmed to 60 s. */
const CLOUD_MIN_SECONDS = 10;
const CLOUD_MAX_SECONDS = 60;

const STEPS = ['提供声音样本', '核对样本文本', '命名并入库'];

interface AsrMeta {
  language: string;
  confidence?: number;
  emotion?: string;
  seconds: number;
}

const CLOUD_PROVIDERS: { id: CloudEngineId; label: string }[] = [
  { id: 'volc', label: '火山引擎' },
  { id: 'ali', label: '百炼' },
  { id: 'minimax', label: 'MiniMax' },
];

const CLOUD_HINTS: Record<CloudEngineId, string[]> = {
  volc: [
    '10~60 秒清晰人声，24 kHz 单声道，不超过 10 MB。',
    '复刻按音色槽位计费，首次用它合成时才激活并扣费。',
  ],
  ali: [
    '10~60 秒清晰人声，音色会绑定到下方所选模型。',
    '复刻音色不能跨模型使用；每次创建按次计费。',
  ],
  minimax: [
    '10 秒~5 分钟清晰人声，不超过 20 MB（这里统一截取 60 秒）。',
    '账户需完成实名认证后才能使用语音克隆。',
  ],
};

/**
 * 声音克隆 — local three-step wizard plus the cloud cloning flow.
 * Cloud providers get a generated voice id and a local label; the label is
 * what "我的云端音色" shows in the picker.
 */
export function ClonePage() {
  const {
    refreshVoices, setView, openSettings, selectVoice, engine,
    cloud, refreshCloud, transcribeAudio, cancelTranscribe,
    cloudVoices, cloneCloudVoice, removeCloudVoice, useCloudVoice,
    aliParams, localEngine, localEngines, serverOnline,
  } = useStudio(useShallow((s) => ({ refreshVoices: s.refreshVoices, setView: s.setView, openSettings: s.openSettings, selectVoice: s.selectVoice, engine: s.engine, cloud: s.cloud, refreshCloud: s.refreshCloud, transcribeAudio: s.transcribeAudio, cancelTranscribe: s.cancelTranscribe, cloudVoices: s.cloudVoices, cloneCloudVoice: s.cloneCloudVoice, removeCloudVoice: s.removeCloudVoice, useCloudVoice: s.useCloudVoice, aliParams: s.aliParams, localEngine: s.localEngine, localEngines: s.localEngines, serverOnline: s.serverOnline })));
  const [subMode, setSubMode] = useState<'ref' | 'design'>('ref');
  const [mode, setMode] = useState<'local' | 'cloud'>(
    engine === 'local' ? 'local' : 'cloud',
  );
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [promptLang, setPromptLang] = useState('auto');
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState('');
  const [clipped, setClipped] = useState<{ file: File; range: TimeRange; sourceDuration: number } | null>(null);
  const [baseDecoded, setBaseDecoded] = useState<{ samples: Float32Array; rate: number } | null>(null);
  const [clipOpen, setClipOpen] = useState(false);
  const [clipError, setClipError] = useState('');
  // WMA/WMV containers Chromium cannot decode: after the backend transcodes
  // them this holds the normalized wav that both preview and clone submit use
  const [transcoded, setTranscoded] = useState<File | null>(null);
  const [transcoding, setTranscoding] = useState(false);
  const [baseQuality, setBaseQuality] = useState<AudioQuality | null>(null);
  const [procQuality, setProcQuality] = useState<AudioQuality | null>(null);
  const [trimSilence, setTrimSilence] = useState(false);
  const [denoise, setDenoise] = useState(false);
  const [processed, setProcessed] = useState<File | null>(null);
  const [prepBusy, setPrepBusy] = useState(false);
  const [prepError, setPrepError] = useState('');
  const [asrBusy, setAsrBusy] = useState(false);
  const [asrError, setAsrError] = useState('');
  const [asrSetup, setAsrSetup] = useState(false);
  const [asrConfirm, setAsrConfirm] = useState(false);
  const [asrPending, setAsrPending] = useState<string | null>(null);
  const [asrPendingMeta, setAsrPendingMeta] = useState<AsrMeta | null>(null);
  const [asrMeta, setAsrMeta] = useState<AsrMeta | null>(null);
  const [asrAttempted, setAsrAttempted] = useState(false);
  const [asrCancelled, setAsrCancelled] = useState(false);
  const [asrText, setAsrText] = useState('');
  // audio changed after text/ASR (clip or preprocess): transcript must be re-confirmed
  const [transcriptStale, setTranscriptStale] = useState(false);

  const [provider, setProvider] = useState<CloudEngineId>(
    engine === 'local' ? 'volc' : engine,
  );
  const [cloudName, setCloudName] = useState('');
  const [cloudPromptText, setCloudPromptText] = useState('');
  const [aliModel, setAliModel] = useState<AliModel>(aliParams.model);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudBusyText, setCloudBusyText] = useState('');
  const [cloudError, setCloudError] = useState('');
  const [cloudSetup, setCloudSetup] = useState(false);
  const [cloudDone, setCloudDone] = useState<CloudVoiceRecord | null>(null);

  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const asrReqRef = useRef<string | null>(null);
  const prepSeqRef = useRef(0);
  const uploadSeqRef = useRef(0);
  // the recognition promise outlives the render that started it, so compare
  // against the latest text rather than the closed-over state
  const promptRef = useRef(promptText);
  promptRef.current = promptText;

  const designOptions = designEngineOptions(cloud, localEngines);
  const designEnabled = designOptions.length > 0;
  const preferredDesign: DesignEngineId | undefined = engine === 'ali' || engine === 'minimax'
    ? engine
    : (engine === 'local' && localEngine === 'voxcpm' ? 'voxcpm' : undefined);
  const cloudKeySet = !!cloud?.secrets?.[provider]?.set;
  const localEngineInfo = localEngines.find((e) => e.id === localEngine);
  const localEngineUsable = isProviderUsable(localEngine, localEngineInfo);
  const localCanClone = supportsCapability(localEngine, 'clone');
  const localEngineLabel = providerName(localEngine);
  const maxLocalSeconds = providerPromptMaxSeconds(localEngine);
  const minLocalSeconds = Math.max(2, providerPromptMinSeconds(localEngine) || 0);
  const asrSeconds = mode === 'local' ? maxLocalSeconds : ASR_SECONDS;
  const promptRequired = providerRequiresPromptText(localEngine);
  const promptLangOptions = providerLanguageOptions(localEngine);
  const promptLangEnabled = providerUsesPromptLang(localEngine);
  const originalBase = transcoded || file;
  const workingBase = mode === 'local' && clipped ? clipped.file : originalBase;
  const effectiveFile = processed || workingBase;
  const previewSource = effectiveFile;
  const quality = procQuality || baseQuality;
  const qualityMaxSeconds = mode === 'local' ? maxLocalSeconds : CLOUD_MAX_SECONDS;
  const qualityMinSeconds = mode === 'local' ? minLocalSeconds : CLOUD_MIN_SECONDS;
  const needsClip = duration > maxLocalSeconds + 0.05;
  const baseDuration = baseDecoded ? baseDecoded.samples.length / baseDecoded.rate : 0;
  const asrAvailable = !!cloud && (
    cloud.prefs.asrKeyMode === 'custom' ? !!cloud.secrets.asr?.set : !!cloud.secrets.ali?.set
  );

  useEffect(() => {
    if (!previewSource) { setAudioUrl(null); return; }
    const url = URL.createObjectURL(previewSource);
    setAudioUrl(url);
    return () => { URL.revokeObjectURL(url); };
  }, [previewSource]);

  useEffect(() => {
    if (subMode === 'design' && !designEnabled) setSubMode('ref');
  }, [subMode, designEnabled]);

  useEffect(() => {
    if (!workingBase) return;
    const seq = ++prepSeqRef.current;
    setPrepError('');
    if (!trimSilence && !denoise) {
      setProcessed(null);
      setProcQuality(null);
      setPrepBusy(false);
      return;
    }
    setPrepBusy(true);
    (async () => {
      try {
        const input = transcoded && !clipped ? workingBase : await toWavFile(workingBase, 24000);
        const blob = await api.preprocessAudio(input, { trim: trimSilence, denoise });
        if (seq !== prepSeqRef.current) return;
        const out = new File(
          [blob],
          `${(file?.name || 'sample').replace(/\.[^.]+$/, '') || 'sample'}.wav`,
          { type: 'audio/wav' },
        );
        const dec = await decodeMono(out);
        if (seq !== prepSeqRef.current) return;
        const q = measureAudio(dec.samples, dec.rate);
        setProcessed(out);
        setProcQuality(q);
        setDuration(q.duration);
        setPrepBusy(false);
      } catch {
        if (seq === prepSeqRef.current) {
          setProcessed(null);
          setProcQuality(null);
          setPrepBusy(false);
          setPrepError('音频处理失败，已保留原样本');
        }
      }
    })();
  }, [workingBase, trimSilence, denoise, transcoded, clipped, file]);

  useEffect(() => {
    if (!providerLanguageOptions(localEngine).some((l) => l.value === promptLang)) setPromptLang('auto');
  }, [localEngine, promptLang]);

  const cancelAsrWork = () => {
    const id = asrReqRef.current;
    asrReqRef.current = null;
    if (id) void cancelTranscribe(id);
  };

  const resetAsr = () => {
    cancelAsrWork();
    setAsrBusy(false);
    setAsrError('');
    setAsrSetup(false);
    setAsrConfirm(false);
    setAsrPending(null);
    setAsrPendingMeta(null);
    setAsrMeta(null);
    setAsrAttempted(false);
    setAsrCancelled(false);
    setAsrText('');
  };

  const hasTranscript = () => !!promptText.trim() || !!asrText.trim()
    || asrAttempted || !!asrMeta || !!asrPending;

  // any audio change (clip reset, preprocess toggle) invalidates the transcript
  // until the user confirms or edits it for the current audio
  const markAudioChanged = () => {
    const stale = hasTranscript() || transcriptStale;
    resetAsr();
    if (stale) setTranscriptStale(true);
  };

  useEffect(() => () => {
    const id = asrReqRef.current;
    if (id) void cancelTranscribe(id);
  }, [cancelTranscribe]);

  const acceptFile = async (f: File) => {
    resetAsr();
    setTranscriptStale(false);
    const seq = ++uploadSeqRef.current;
    setError('');
    setCloudError('');
    setCloudDone(null);
    setFile(f);
    setTranscoded(null);
    setClipped(null);
    setBaseDecoded(null);
    setClipOpen(false);
    setClipError('');
    setPromptText('');
    setBaseQuality(null);
    setProcQuality(null);
    setProcessed(null);
    setPrepBusy(false);
    setPrepError('');
    setTrimSilence(false);
    setDenoise(false);
    setDuration(0);
    try {
      const dec = await decodeMono(f);
      if (seq !== uploadSeqRef.current) return;
      const q = measureAudio(dec.samples, dec.rate);
      setBaseDecoded(dec);
      setBaseQuality(q);
      setDuration(q.duration);
      setStep(2);
      return;
    } catch {
      /* exotic container: fall through to backend transcode */
    }
    if (seq !== uploadSeqRef.current) return;
    // the browser cannot decode this container: ask the backend (torchaudio →
    // soundfile → ffmpeg) to transcode it; preview and submit then use the wav
    setTranscoding(true);
    try {
      const blob = await api.decodeAudio(f);
      if (seq !== uploadSeqRef.current) return;
      const wav = new File(
        [blob],
        `${f.name.replace(/\.[^.]+$/, '') || 'sample'}.wav`,
        { type: 'audio/wav' },
      );
      setTranscoded(wav);
      try {
        const dec = await decodeMono(wav);
        if (seq !== uploadSeqRef.current) return;
        const q = measureAudio(dec.samples, dec.rate);
        setBaseDecoded(dec);
        setBaseQuality(q);
        setDuration(q.duration);
      } catch { /* keep audio metadata duration */ }
      setStep(2);
    } catch {
      if (seq !== uploadSeqRef.current) return;
      setFile(null);
      setTranscoded(null);
      setError('这个格式浏览器与后端都无法解码（后端转码需要电脑装有 ffmpeg）。请先转成 WAV、MP3 或 M4A 再试。');
    } finally {
      if (seq === uploadSeqRef.current) setTranscoding(false);
    }
  };

  const openClipEditor = async () => {
    if (!originalBase || transcoding || prepBusy || prepError) return;
    setClipError('');
    if (baseDecoded) {
      setClipOpen(true);
      return;
    }
    try {
      const dec = await decodeMono(originalBase);
      setBaseDecoded(dec);
      setClipOpen(true);
    } catch {
      setClipError('无法读取音频波形，请更换文件');
    }
  };

  const cancelClip = () => {
    setClipOpen(false);
    setClipError('');
  };

  const applyClip = (range: TimeRange) => {
    if (!baseDecoded) {
      setClipError('无法读取音频波形，请更换文件');
      return;
    }
    const sourceDuration = baseDecoded.samples.length / baseDecoded.rate;
    const checked = normalizeClipRange(range, sourceDuration, {
      minSeconds: minLocalSeconds, maxSeconds: maxLocalSeconds,
    });
    if (!checked.ok) {
      setClipError(checked.message);
      return;
    }
    const sliced = sliceMonoSamples(baseDecoded.samples, baseDecoded.rate, checked.range);
    if (!sliced.length) {
      setClipError('片段无效');
      return;
    }
    const baseName = (file?.name || 'sample').replace(/\.[^.]+$/, '') || 'sample';
    const out = new File(
      [encodeWav(sliced, baseDecoded.rate)],
      `${baseName}_${checked.range.start.toFixed(1)}-${checked.range.end.toFixed(1)}.wav`,
      { type: 'audio/wav' },
    );
    const q = measureAudio(sliced, baseDecoded.rate);
    setClipped({ file: out, range: checked.range, sourceDuration });
    setProcessed(null);
    setProcQuality(null);
    setPrepError('');
    setBaseQuality(q);
    setDuration(q.duration);
    setClipOpen(false);
    setClipError('');
    resetAsr();
    setPromptText('');
    setTranscriptStale(false);
    setError('');
  };

  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => chunksRef.current.push(e.data);
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        acceptFile(new File([blob], 'recording.webm', { type: 'audio/webm' }));
        stream.getTracks().forEach((t) => t.stop());
      };
      mediaRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setError('无法访问麦克风，请检查系统权限');
    }
  };

  const stopRec = () => {
    mediaRef.current?.stop();
    setRecording(false);
  };

  const stopAsr = () => {
    cancelAsrWork();
    setAsrBusy(false);
    setAsrError('');
    setAsrCancelled(true);
  };

  const goCloudSettings = () => {
    setView('settings');
    window.setTimeout(() => {
      document.getElementById('cloud-settings')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 60);
  };

  const startAsr = async (force = false) => {
    if (!file || transcoding || prepBusy || prepError || asrBusy) return;
    if (needsClip) {
      setAsrError(`音频超过 ${maxLocalSeconds} 秒，请先在波形上选择片段`);
      return;
    }
    if (!force && promptText.trim()) {
      setAsrError('');
      setAsrConfirm(true);
      return;
    }
    setAsrConfirm(false);
    setAsrPending(null);
    setAsrPendingMeta(null);
    setAsrError('');
    setAsrSetup(false);

    let cfg = cloud;
    if (!cfg) {
      await refreshCloud();
      cfg = useStudio.getState().cloud;
    }
    const custom = cfg?.prefs.asrKeyMode === 'custom';
    const hasKey = custom ? cfg?.secrets.asr.set : cfg?.secrets.ali.set;
    if (!hasKey) {
      setAsrError('还没有配置语音识别 API Key，请先在设置中填写。');
      setAsrSetup(true);
      return;
    }

    const reqId = `asr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    asrReqRef.current = reqId;
    const textAtStart = promptText;
    setAsrBusy(true);
    setAsrAttempted(true);
    setAsrCancelled(false);
    setAsrText('');
    try {
      const src = processed || workingBase;
      if (!src) return;
      let wav = await toWavFile(src, 16000);
      wav = await trimWavFile(wav, asrSeconds);
      const audio = new Uint8Array(await wav.arrayBuffer());
      const res = await transcribeAudio({ reqId, audio, language: '' });
      if (asrReqRef.current !== reqId) return;
      if (!res.ok) {
        setAsrAttempted(false);
        setAsrError(res.message);
        setAsrSetup(res.code === 'no_key');
        return;
      }
      const recognized = String(res.text || '').trim();
      if (!recognized) {
        setAsrError('未识别到文字，请手动填写');
        return;
      }
      const meta: AsrMeta = {
        language: res.language,
        seconds: res.durationSec,
        ...(res.confidence !== undefined ? { confidence: res.confidence } : {}),
        ...(res.emotion ? { emotion: res.emotion } : {}),
      };
      setAsrText(recognized);
      const current = promptRef.current;
      if (current !== textAtStart && current.trim()) {
        setAsrPending(recognized);
        setAsrPendingMeta(meta);
      } else {
        setPromptText(recognized);
        setAsrMeta(meta);
        setTranscriptStale(false);
      }
    } catch {
      if (asrReqRef.current === reqId) {
        setAsrAttempted(false);
        setAsrError('这段音频无法读取，请换一段 WAV、MP3 或 M4A');
      }
    } finally {
      if (asrReqRef.current === reqId) {
        asrReqRef.current = null;
        setAsrBusy(false);
      }
    }
  };

  const submit = async () => {
    if (!file) { setError('请先选择或录制一段声音样本'); return; }
    if (prepBusy || prepError) return;
    if (needsClip) {
      setError(`音频超过 ${maxLocalSeconds} 秒，请在波形上选择片段`);
      return;
    }
    if (transcriptStale && promptText.trim()) {
      setError('音频已更改，请确认参考文本与当前音频一致');
      return;
    }
    const gate = decideClipTranscript({
      clipApplied: !!clipped,
      text: promptText,
      asrAvailable,
      asrAttempted,
      asrCancelled,
      asrText,
    });
    if (!gate.ok) { setError(gate.message); return; }
    if (promptRequired && !promptText.trim()) { setError('请填写与音频一致的文本'); return; }
    if (duration > 0 && duration < minLocalSeconds) {
      setError(`样本太短（不足 ${minLocalSeconds} 秒），请提供 ${Math.max(3, minLocalSeconds)}~${maxLocalSeconds} 秒的清晰人声`);
      return;
    }
    if (!localCanClone) {
      setError(`${localEngineLabel} 不支持声音克隆`);
      return;
    }
    if (!localEngineUsable) {
      setError(`${localEngineLabel} 尚未安装或缺少运行环境，请先前往 设置 → 下载管理`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      // normalise to mono 24 kHz WAV in the renderer: clean machines have no
      // ffmpeg, and a browser recording is webm/opus. A backend-transcoded
      // payload is already wav; an original file the browser decodes gets
      // the usual renderer path, an exotic container goes to the server raw.
      let payloadFile = processed || clipped?.file || transcoded || file;
      if (!processed && !clipped && !transcoded && payloadFile.type !== 'audio/wav') {
        setBusyText('正在转码音频…');
        try {
          payloadFile = await toWavFile(payloadFile);
        } catch {
          /* exotic container the browser can't decode — let the server try */
        }
      }
      setBusyText('正在入库…');
      const v = await api.cloneVoice(payloadFile, promptText, name || '我的音色', tags, localEngine, promptLang);
      await refreshVoices();
      selectVoice(v.id);
      setStep(4);
    } catch (e) {
      setError(e instanceof Error ? e.message : '克隆失败');
    } finally {
      setBusy(false);
      setBusyText('');
    }
  };

  const switchMode = (next: 'local' | 'cloud') => {
    if (next === mode) return;
    setMode(next);
    setError('');
    markAudioChanged();
    setClipped(null);
    setClipOpen(false);
    setClipError('');
    setProcessed(null);
    setProcQuality(null);
    setPrepBusy(false);
    setPrepError('');
    setTrimSilence(false);
    setDenoise(false);
    if (baseDecoded) {
      const q = measureAudio(baseDecoded.samples, baseDecoded.rate);
      setBaseQuality(q);
      setDuration(q.duration);
    }
  };

  const submitCloud = async () => {
    if (!file) { setCloudError('请先选择或录制一段人声'); return; }
    if (prepBusy || prepError) return;
    if (!cloudName.trim()) { setCloudError('请填写音色名称'); return; }
    setCloudError('');
    setCloudSetup(false);
    setCloudDone(null);

    let cfg = cloud;
    if (!cfg) {
      await refreshCloud();
      cfg = useStudio.getState().cloud;
    }
    if (!cfg?.secrets?.[provider]?.set) {
      setCloudError(`还没有填写 ${cloudEngineShort(provider)} API Key。`);
      setCloudSetup(true);
      return;
    }

    setCloudBusy(true);
    try {
      setCloudBusyText('正在转码音频…');
      let wav = processed || await toWavFile(transcoded || file, 24000);
      wav = await trimWavFile(wav, CLOUD_MAX_SECONDS);
      const seconds = (wav.size - 44) / 2 / 24000;
      if (seconds < CLOUD_MIN_SECONDS) {
        setCloudError(`云端克隆需要至少 ${CLOUD_MIN_SECONDS} 秒人声（当前约 ${seconds.toFixed(1)} 秒）`);
        return;
      }
      const audio = new Uint8Array(await wav.arrayBuffer());
      setCloudBusyText('正在上传并复刻…');
      const res = await cloneCloudVoice({
        provider,
        name: cloudName.trim(),
        audio,
        ...(provider === 'ali' ? { targetModel: aliModel } : {}),
        ...(provider === 'volc' ? { language: 0 } : {}),
      });
      if (!res.ok) {
        setCloudError(res.detail ? `${res.message}（${res.detail}）` : res.message);
        setCloudSetup(res.code === 'no_key');
        return;
      }
      const rec: CloudVoiceRecord = {
        id: res.voiceId,
        name: res.name,
        engine: res.provider,
        createdAt: Date.now(),
      };
      if (res.model) rec.model = res.model;
      if (useStudio.getState().serverOnline) {
        try {
          setCloudBusyText('正在保存本地共用音色…');
          const prompt = cloudPromptText.trim();
          const localVoice = await api.cloneVoice(
            wav,
            prompt,
            cloudName.trim(),
            `${cloudEngineShort(provider)} 云端`,
            prompt ? 'cosyvoice' : 'voxcpm',
            'auto',
          );
          const bindings = {
            [provider]: {
              id: res.voiceId,
              ...(provider === 'ali' ? { model: res.model ?? aliModel } : {}),
            },
          };
          await api.updateVoice(localVoice.id, { bindings });
          await refreshVoices();
        } catch { /* cloud clone succeeded; local shared reference is best-effort */ }
      }
      setCloudDone(rec);
    } catch {
      setCloudError('这段音频无法读取，请换一段 WAV、MP3 或 M4A');
    } finally {
      setCloudBusy(false);
      setCloudBusyText('');
    }
  };

  const asrChars = promptText.replace(/\s/g, '').length;
  const asrCps = asrMeta && asrMeta.seconds > 0 ? asrChars / asrMeta.seconds : 0;
  const asrZh = !!asrMeta && /^zh/i.test(asrMeta.language);
  const asrMismatch = !!asrMeta && asrMeta.confidence === undefined && asrMeta.seconds >= 1
    && asrChars > 0 && (asrCps < (asrZh ? 1 : 1.5) || asrCps > (asrZh ? 8.5 : 28));

  const qualityBlock = quality ? (
    <div className="audio-quality">
      <div className="audio-quality-head">
        <span className="audio-quality-meta">样本指标</span>
        {((mode === 'local' && file && !transcoding) || serverOnline) && (
          <div className="audio-quality-tools">
            {mode === 'local' && file && !transcoding && (
              <button
                type="button"
                className={`${needsClip || clipOpen ? 'cs-tonal' : 'cs-ghost'} sm`}
                aria-pressed={clipOpen}
                disabled={prepBusy || !!prepError}
                onClick={() => { if (clipOpen) cancelClip(); else void openClipEditor(); }}
              >
                选择片段
              </button>
            )}
            {serverOnline && (
              <>
                <button
                  type="button"
                  className={`${trimSilence ? 'cs-tonal' : 'cs-ghost'} sm`}
                  aria-pressed={trimSilence}
                  disabled={prepBusy || transcoding}
                  onClick={() => { markAudioChanged(); setTrimSilence((v) => !v); }}
                >
                  裁剪静音
                </button>
                <button
                  type="button"
                  className={`${denoise ? 'cs-tonal' : 'cs-ghost'} sm`}
                  aria-pressed={denoise}
                  disabled={prepBusy || transcoding}
                  onClick={() => { markAudioChanged(); setDenoise((v) => !v); }}
                >
                  降噪
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <CloneQualityChecks
        quality={quality}
        minSeconds={qualityMinSeconds}
        maxSeconds={qualityMaxSeconds}
      />
      {prepBusy && (
        <p className="clone-msg">
          <Loader2 size={16} className="spin" />正在处理音频…
        </p>
      )}
      {prepError && (
        <p className="clone-msg err">
          <TriangleAlert size={16} /><span>{prepError}</span>
        </p>
      )}
      {mode === 'local' && clipError && (
        <p className="clone-msg err">
          <TriangleAlert size={16} /><span>{clipError}</span>
        </p>
      )}
    </div>
  ) : null;

  const sampleCard = (title: string, helpText: string) => (
    <div className="clone-card">
      <h3>
        {title}
        <HelpTip label={`${title}：查看说明`} text={helpText} />
      </h3>
      <div
        className="clone-drop"
        onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('over'); }}
        onDragLeave={(e) => e.currentTarget.classList.remove('over')}
        onDrop={(e) => {
          e.preventDefault();
          e.currentTarget.classList.remove('over');
          const f = e.dataTransfer.files[0];
          if (f) acceptFile(f);
        }}
      >
        <Upload />
        <div>{file ? file.name : '把音频文件拖到这里，或者'}</div>
        <div style={{ marginTop: 14, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          <label className="cs-tonal" style={{ cursor: 'pointer' }}>
            选择文件
            <input type="file" accept="audio/*" style={{ display: 'none' }}
              onChange={(e) => e.target.files?.[0] && acceptFile(e.target.files[0])} />
          </label>
          <button className={`rec-btn ${recording ? 'recording' : ''}`} onClick={recording ? stopRec : startRec}>
            {recording ? <><Square size={18} />停止录音</> : <><Mic size={18} />开始录音</>}
          </button>
        </div>
      </div>
      {audioUrl && (
        <audio className="clone-audio-preview" src={audioUrl} controls
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)} />
      )}
      {file && (
        <p className="hint" style={{ marginTop: 12, marginBottom: 0 }}>
          已选择 {file.name}
          {duration > 0 && ` · ${duration.toFixed(1)} 秒`}
        </p>
      )}
      {qualityBlock}
      {transcoding && (
        <p className="clone-msg" style={{ marginTop: 12, marginBottom: 0 }}>
          <Loader2 size={18} className="spin" />浏览器无法直接解码该格式，正在由后端转码…
        </p>
      )}
      {!transcoding && error && (
        <p className="clone-msg err" style={{ marginTop: 12, marginBottom: 0 }}>
          <TriangleAlert size={18} />{error}
        </p>
      )}
    </div>
  );

  const localFlow = (
    <>
      {!localEngineUsable && (
        <div className="clone-asr-bar clone-engine-warn" role="status">
          <span>
            {localEngineInfo?.needs_env
              ? `${localEngineLabel} 缺少运行环境，需要先下载运行环境`
              : `${localEngineLabel} 尚未安装`}
          </span>
          <div className="clone-asr-bar-ctl">
            <button className="cs-tonal sm" onClick={() => openSettings('downloads')}>去下载管理</button>
          </div>
        </div>
      )}
      {localEngineUsable && !localCanClone && (
        <div className="clone-asr-bar clone-engine-warn" role="status">
          <span>{localEngineLabel} 不支持声音克隆</span>
        </div>
      )}
      <div className="clone-steps" role="list" aria-label="克隆步骤">
        {STEPS.map((label, i) => (
          <div key={label} role="listitem" className={`clone-step ${step >= i + 1 ? 'on' : ''}`}>
            <i>{step > i + 1 ? <Check size={14} /> : i + 1}</i>
            {label}
          </div>
        ))}
      </div>

      {/* left column carries the sample flow (step 1 + 2); step 3 sits on the
          right so the upload drop zone no longer stretches across the page */}
      <div className="clone-grid clone-grid-local">
        <div className="clone-col">
          <div className="clone-card">
            <h3>
              第一步 · 提供声音样本
              <HelpTip
                label="提供声音样本：查看说明"
                text={`上传 ${Math.max(3, minLocalSeconds)}~${maxLocalSeconds} 秒清晰人声，或直接录音。内容尽量自然、无背景噪音；超过 ${maxLocalSeconds} 秒时在波形上选择片段并更新参考文本，不会自动截断。WMA 等特殊格式会自动经后端转码（电脑需装有 ffmpeg）。`}
              />
            </h3>
            <div
              className="clone-drop"
              onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('over'); }}
              onDragLeave={(e) => e.currentTarget.classList.remove('over')}
              onDrop={(e) => {
                e.preventDefault();
                e.currentTarget.classList.remove('over');
                const f = e.dataTransfer.files[0];
                if (f) acceptFile(f);
              }}
            >
              <Upload />
              <div>{file ? file.name : '把音频文件拖到这里，或者'}</div>
              <div style={{ marginTop: 14, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                <label className="cs-tonal" style={{ cursor: 'pointer' }}>
                  选择文件
                  <input type="file" accept="audio/*" style={{ display: 'none' }}
                    onChange={(e) => e.target.files?.[0] && acceptFile(e.target.files[0])} />
                </label>
                <button className={`rec-btn ${recording ? 'recording' : ''}`} onClick={recording ? stopRec : startRec}>
                  {recording ? <><Square size={18} />停止录音</> : <><Mic size={18} />开始录音</>}
                </button>
              </div>
            </div>
            {audioUrl && (
              <audio className="clone-audio-preview" src={audioUrl} controls
                onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)} />
            )}
            {file && (
              <p className="hint" style={{ marginTop: 12, marginBottom: 0 }}>
                已选择 {file.name}
                {duration > 0 && ` · ${duration.toFixed(1)} 秒`}
                {mode === 'local' && needsClip && ` · 超过 ${maxLocalSeconds} 秒`}
                {mode === 'local' && clipped && ` · 片段 ${clipped.range.start.toFixed(1)}–${clipped.range.end.toFixed(1)}s`}
              </p>
            )}
            {qualityBlock}
            {clipOpen && baseDecoded && (
              <RefClipEditor
                key={`clip-${localEngine}-${baseDecoded.samples.length}-${clipped?.range.start ?? 0}-${clipped?.range.end ?? 0}`}
                samples={baseDecoded.samples}
                rate={baseDecoded.rate}
                duration={baseDuration}
                minSeconds={minLocalSeconds}
                maxSeconds={maxLocalSeconds}
                initialRange={clipped?.range || null}
                onApply={applyClip}
                onCancel={cancelClip}
              />
            )}
            {transcoding && (
              <p className="clone-msg" style={{ marginTop: 12, marginBottom: 0 }}>
                <Loader2 size={18} className="spin" />浏览器无法直接解码该格式，正在由后端转码…
              </p>
            )}
            {!transcoding && step < 2 && error && (
              <p className="clone-msg err" style={{ marginTop: 12, marginBottom: 0 }}>
                <TriangleAlert size={18} />{error}
              </p>
            )}
          </div>

          <div className={`clone-card ${step >= 2 ? '' : 'locked'}`}>
            <div className="clone-step2-head">
              <h3>
                第二步 · 核对样本文本
                <HelpTip
                  label="核对样本文本：查看说明"
                  text={promptRequired
                    ? '输入与当前音频（或所选片段）内容完全一致的文字，用于对齐声音特征。也可以点「自动识别文字」让云语音识别填写；文字与录音不符会明显降低克隆质量。'
                    : '参考文本可留空，填写与当前音频一致的文本通常能提升音色稳定性。也可以点「自动识别文字」让云语音识别填写。'}
                />
              </h3>
              <div className="clone-asr-ctl">
                {asrBusy ? (
                  <>
                    <button className="cs-tonal sm" disabled>
                      <Loader2 size={16} className="spin" />识别中…
                    </button>
                    <button className="cs-text sm" onClick={stopAsr}>取消</button>
                  </>
                ) : (
                  <button
                    className="cs-tonal sm"
                    onClick={() => void startAsr()}
                    disabled={!file || transcoding || prepBusy || !!prepError}
                  >
                    <Sparkles size={16} />自动识别文字
                  </button>
                )}
              </div>
            </div>
            <div className="clone-field" style={{ marginBottom: 0 }}>
              <textarea
                value={promptText}
                onChange={(e) => {
                  setPromptText(e.target.value);
                  setTranscriptStale(false);
                  if (asrError) setAsrError('');
                }}
                placeholder={promptRequired
                  ? '例如：希望你以后能够做的比我还好呦。'
                  : '可选：填写与音频一致的文本'}
                aria-label="样本文本"
              />
            </div>

            {asrConfirm && (
              <div className="clone-asr-bar">
                <span>将用识别结果替换当前文本，继续吗？</span>
                <div className="clone-asr-bar-ctl">
                  <button className="cs-tonal sm" onClick={() => void startAsr(true)}>继续识别</button>
                  <button className="cs-text sm" onClick={() => setAsrConfirm(false)}>取消</button>
                </div>
              </div>
            )}

            {transcriptStale && (
              <div className="clone-asr-bar">
                <span>音频已更改，请核对文本与当前音频一致</span>
                <div className="clone-asr-bar-ctl">
                  <button className="cs-tonal sm" onClick={() => setTranscriptStale(false)}>文本一致</button>
                  <button
                    className="cs-text sm"
                    onClick={() => { setPromptText(''); setTranscriptStale(false); }}
                  >
                    清空文本
                  </button>
                </div>
              </div>
            )}

            {asrPending && (
              <div className="clone-asr-bar">
                <span title={asrPending}>
                  识别完成「{asrPending.length > 36 ? `${asrPending.slice(0, 36)}…` : asrPending}」，但文本已被修改
                </span>
                <div className="clone-asr-bar-ctl">
                  <button
                    className="cs-tonal sm"
                    onClick={() => { setPromptText(asrPending); setAsrText(asrPending); setAsrMeta(asrPendingMeta); setAsrPending(null); setAsrPendingMeta(null); setAsrError(''); setTranscriptStale(false); }}
                  >
                    使用识别结果
                  </button>
                  <button className="cs-text sm" onClick={() => { setAsrPending(null); setAsrPendingMeta(null); }}>保留当前文本</button>
                </div>
              </div>
            )}

            {asrMeta && (
              <div className={`asr-meta ${asrMismatch ? 'warn' : ''}`}>
                {asrMeta.language && <span>识别语种 {asrMeta.language}</span>}
                {asrMeta.confidence !== undefined && <span>置信度 {Math.round(asrMeta.confidence * 100)}%</span>}
                {asrMeta.emotion && <span>{asrMeta.emotion}</span>}
                {asrMismatch && (
                  <span className="asr-meta-warn">
                    <TriangleAlert size={14} />文本与时长不符，请核对
                  </span>
                )}
              </div>
            )}

            {asrError && (
              <p className="clone-msg err clone-asr-msg">
                <TriangleAlert size={18} /><span>{asrError}</span>
                {asrSetup && <button className="cs-text" onClick={goCloudSettings}>去设置</button>}
              </p>
            )}

            {needsClip && (
              <p className="clone-asr-hint">音频超过 {maxLocalSeconds} 秒，请先在波形上选择片段。</p>
            )}
          </div>
        </div>

        <div className={`clone-card ${step >= 2 ? '' : 'locked'}`}>
          <h3>第三步 · 命名并入库</h3>
          <div className="clone-field">
            <label>音色名称</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：我的主播腔" />
          </div>
          <div className="clone-field">
            <label>标签（空格分隔，最多 4 个）</label>
            <input type="text" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="例如：中文 男 沉稳" />
          </div>
          {promptLangEnabled && (
            <div className="clone-field">
              <label>参考文本语种{promptRequired ? '' : '（可选）'}</label>
              <Dropdown
                value={promptLang}
                ariaLabel="参考文本语种"
                options={promptLangOptions}
                onChange={setPromptLang}
              />
            </div>
          )}
          {error && <p className="clone-msg err"><TriangleAlert size={18} />{error}</p>}
          <div className="clone-actions">
            <button
              className="cs-primary"
              onClick={submit}
              disabled={busy || transcoding || prepBusy || !!prepError || !file || !localEngineUsable || !localCanClone}
            >
              <Check size={18} />{busy ? (busyText || '处理中…') : '完成克隆'}
            </button>
          </div>
          {step === 4 && (
            <p className="clone-msg ok">
              <CircleCheck size={18} />克隆完成，已设为当前音色。
              <button className="cs-text" onClick={() => setView('square')}>去声音广场</button>
            </p>
          )}
        </div>
      </div>
    </>
  );

  const providerTabs = (
    <div className="clone-providers" role="radiogroup" aria-label="云端复刻服务">
      {CLOUD_PROVIDERS.map((p) => (
        <button
          key={p.id}
          type="button"
          role="radio"
          aria-checked={provider === p.id}
          className={`clone-provider ${provider === p.id ? 'on' : ''}`}
          onClick={() => {
            setProvider(p.id);
            setCloudError('');
            setCloudSetup(false);
            setCloudDone(null);
          }}
        >
          {p.label}
        </button>
      ))}
    </div>
  );

  const cloudLocked = (
    <div className="clone-lock">
      <div className="clone-card">
        <h3>
          选择服务
          <HelpTip
            label="云端复刻说明"
            text="云端复刻会把样本上传到对应服务商，生成一个只属于你的音色。标签只保存在本机，服务商侧使用自动生成的 ID。"
          />
        </h3>
        {providerTabs}
        <CloudUnavailable
          provider={provider}
          state="no-key"
          message={`还没有接入 ${cloudProviderName(provider)} API，云端复刻和音色列表都不可用。`}
          onSettings={goCloudSettings}
        />
      </div>
    </div>
  );

  const cloudFlow = (
    <div className="clone-grid">
      <div className="clone-col">
        {sampleCard(
          '第一步 · 云端复刻样本',
          '上传或录制 10~60 秒清晰人声。云端会截取前 60 秒，24 kHz 单声道；三种服务商共用这一段样本。',
        )}
      </div>

      <div className="clone-card">
        <h3>
          第二步 · 选择服务并命名
          <HelpTip
            label="云端复刻说明"
            text="云端复刻会把样本上传到对应服务商，生成一个只属于你的音色。标签只保存在本机，服务商侧使用自动生成的 ID。"
          />
        </h3>
        {providerTabs}
        <div className="clone-field">
          <label>音色名称</label>
          <input
            type="text"
            value={cloudName}
            onChange={(e) => setCloudName(e.target.value)}
            placeholder="例如：我的云端音色"
            maxLength={40}
          />
        </div>
        {provider === 'ali' && (
          <div className="clone-field">
            <label>绑定模型</label>
            <Dropdown
              value={aliModel}
              ariaLabel="百炼绑定模型"
              options={ALI_MODELS.map((m) => ({ value: m.id, label: m.label }))}
              onChange={(v) => setAliModel(v as AliModel)}
            />
          </div>
        )}
        <div className="clone-field">
          <label>参考文本（可选）</label>
          <input
            type="text"
            value={cloudPromptText}
            onChange={(e) => setCloudPromptText(e.target.value)}
            placeholder="与样本内容一致的文字"
            maxLength={2000}
          />
        </div>
        <ul className="clone-req">
          {CLOUD_HINTS[provider].map((t) => <li key={t}>{t}</li>)}
          <li>
            {cloudKeySet ? 'API Key 已配置。' : (
              <>还没有配置这个服务的 API Key，<button type="button" className="clone-req-link" onClick={goCloudSettings}>去设置</button></>
            )}
          </li>
        </ul>
        {cloudError && (
          <p className="clone-msg err">
            <TriangleAlert size={18} /><span>{cloudError}</span>
            {cloudSetup && <button className="cs-text" onClick={goCloudSettings}>去设置</button>}
          </p>
        )}
        {cloudDone && (
          <p className="clone-msg ok">
            <CircleCheck size={18} />克隆完成，已加入「我的云端音色」。
            <button
              className="cs-text"
              onClick={() => { useCloudVoice(cloudDone); setView('synth'); }}
            >
              去合成
            </button>
          </p>
        )}
        <div className="clone-actions">
          <button
            className="cs-primary"
            onClick={() => void submitCloud()}
            disabled={cloudBusy || transcoding || prepBusy || !!prepError || !file || !cloudName.trim()}
          >
            {cloudBusy
              ? <><Loader2 size={18} className="spin" />{cloudBusyText || '复刻中…'}</>
              : <><Check size={18} />开始云端复刻</>}
          </button>
        </div>
      </div>

      <div className="clone-card">
        <h3>我的云端音色</h3>
        {cloudVoices.length === 0 ? (
          <p className="clone-asr-hint">还没有云端音色。复刻完成后会出现在这里，并可在合成页的「更换音色」里选用。</p>
        ) : (
          <ul className="clone-voice-list">
            {cloudVoices.map((v) => (
              <li key={`${v.engine}:${v.id}`} className="clone-voice-row">
                <div className="clone-voice-meta">
                  <b>{v.name}</b>
                  <span>
                    {cloudEngineShort(v.engine)}
                    {v.model ? ` · ${v.model}` : ''} · {v.id}
                  </span>
                </div>
                <div className="clone-voice-actions">
                  <button
                    className="cs-text sm"
                    onClick={() => { useCloudVoice(v); setView('synth'); }}
                  >
                    使用
                  </button>
                  <button
                    className="cs-text sm danger"
                    onClick={() => removeCloudVoice(v.engine, v.id)}
                    title="只从本机列表移除，不会删除服务商侧的音色"
                  >
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  return (
    <div className="clone-wrap">
      <div className="cs-page-head clone-head">
        <h1 className="cs-h1">
          声音克隆
          <HelpTip
            label="声音克隆：查看说明"
            text="本地克隆需要样本和文字稿，不产生云端费用；云端克隆把样本上传到火山引擎、百炼或 MiniMax，生成可用 API 调用的音色。声音设计按文字描述直接生成音色。"
          />
        </h1>
        {designEnabled && (
          <div className="clone-submodes" role="tablist" aria-label="声音创建方式">
            <button
              role="tab"
              aria-selected={subMode === 'ref'}
              className={`clone-submode ${subMode === 'ref' ? 'on' : ''}`}
              onClick={() => setSubMode('ref')}
            >
              参考音频
            </button>
            <button
              role="tab"
              aria-selected={subMode === 'design'}
              className={`clone-submode ${subMode === 'design' ? 'on' : ''}`}
              onClick={() => setSubMode('design')}
            >
              声音设计
            </button>
          </div>
        )}
      </div>

      {subMode === 'design' && designEnabled ? (
        <VoiceDesignPanel options={designOptions} preferredEngine={preferredDesign} />
      ) : (
        <>
          <div className="clone-modes" role="tablist" aria-label="克隆方式">
            <button
              role="tab"
              aria-selected={mode === 'local'}
              className={`clone-step ${mode === 'local' ? 'on' : ''}`}
              onClick={() => switchMode('local')}
            >
              本地克隆
              <span>不联网 · {localEngineLabel}</span>
            </button>
            <button
              role="tab"
              aria-selected={mode === 'cloud'}
              className={`clone-step ${mode === 'cloud' ? 'on' : ''}`}
              onClick={() => switchMode('cloud')}
            >
              云端克隆
              <span>火山 / 百炼 / MiniMax</span>
            </button>
          </div>

          {mode === 'local' ? localFlow : (cloudKeySet ? cloudFlow : cloudLocked)}
        </>
      )}
    </div>
  );
}
