import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Loader2, Play, Square, X } from 'lucide-react';
import * as api from '../api';
import { useStudio, voicesForEngine } from '../store';
import {
  LOCAL_PROVIDER_IDS, buildProviderRequest, isProviderNoRef, isProviderUsable,
  providerById, providerName, providerParamDefaults, providerStateText,
} from '../providers';
import { buildExpressionInstruct } from '../expression';
import { voiceFit } from '../voiceFit';
import { buildWavBlob } from '../cloud/engines';
import { ModalMask } from './ModalMask';
import { decodeMono } from '../wav';
import {
  measureAudio, qualityGrade, qualityGradeLabel, qualityIssueLabel, qualityIssues,
} from '../audioQuality';
import type { LocalEngineId, Voice } from '../types';
import { useShallow } from 'zustand/react/shallow';

type SideState = {
  status: 'idle' | 'running' | 'done' | 'error';
  error?: string;
  url?: string;
  elapsed?: number;
  duration?: number;
  rate?: number;
  rtf?: number;
  grade?: string;
  issues?: string[];
  voiceName?: string;
};

type SynthResult = {
  chunks: Int16Array[];
  rate: number;
  elapsed: number;
};

export function CompareModal({ onClose }: { onClose: () => void }) {
  const {
    text, voices, localEngines, localEngine, currentVoiceId, localParams, synthParams,
    chips, customInstruct, serverOnline,
  } = useStudio(useShallow((s) => ({ text: s.text, voices: s.voices, localEngines: s.localEngines, localEngine: s.localEngine, currentVoiceId: s.currentVoiceId, localParams: s.localParams, synthParams: s.synthParams, chips: s.chips, customInstruct: s.customInstruct, serverOnline: s.serverOnline })));

  const usable = useMemo(
    () => LOCAL_PROVIDER_IDS.filter((id) => isProviderUsable(id, localEngines.find((e) => e.id === id))),
    [localEngines],
  );
  const usableKey = usable.join(',');

  const pickDefault = (exclude?: string): LocalEngineId => {
    if (usable.includes(localEngine) && localEngine !== exclude) return localEngine;
    return usable.find((id) => id !== exclude) || usable[0] || localEngine;
  };

  const [aEngine, setAEngine] = useState<LocalEngineId>(() => pickDefault());
  const [bEngine, setBEngine] = useState<LocalEngineId>(() => pickDefault(localEngine) === localEngine
    ? (usable.find((id) => id !== localEngine) || '')
    : pickDefault(localEngine));
  const [aVoice, setAVoice] = useState('');
  const [bVoice, setBVoice] = useState('');
  const [aRes, setARes] = useState<SideState>({ status: 'idle' });
  const [bRes, setBRes] = useState<SideState>({ status: 'idle' });
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const handleRef = useRef<{ cancel(): void } | null>(null);
  const urlsRef = useRef<string[]>([]);

  const revokeUrls = () => {
    for (const u of urlsRef.current) {
      try { URL.revokeObjectURL(u); } catch { /* noop */ }
    }
    urlsRef.current = [];
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
      handleRef.current?.cancel();
      handleRef.current = null;
      revokeUrls();
    };
  }, []);

  useEffect(() => {
    if (!usable.length) return;
    if (!usable.includes(aEngine)) setAEngine(pickDefault());
    if (!usable.includes(bEngine)) setBEngine(pickDefault(usable.includes(aEngine) ? aEngine : undefined));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usableKey]);

  const voicesFor = (engineId: LocalEngineId): Voice[] => {
    const params = localParams[engineId] || providerParamDefaults(engineId);
    const noRef = isProviderNoRef(engineId, params);
    const list = voicesForEngine(voices, engineId);
    if (noRef) return list;
    const fit = list.filter((v) => voiceFit(v, engineId, { voxMode: String(params.mode || '') }).status !== 'blocked');
    return fit.length ? fit : list;
  };

  const aVoices = useMemo(() => voicesFor(aEngine), [voices, aEngine, localParams]);
  const bVoices = useMemo(() => voicesFor(bEngine), [voices, bEngine, localParams]);

  useEffect(() => {
    if (!aVoices.length) { setAVoice(''); return; }
    if (!aVoices.some((v) => v.id === aVoice)) {
      setAVoice(aVoices.find((v) => v.id === currentVoiceId)?.id || aVoices[0].id);
    }
  }, [aEngine, aVoices, currentVoiceId]);

  useEffect(() => {
    if (!bVoices.length) { setBVoice(''); return; }
    if (!bVoices.some((v) => v.id === bVoice)) {
      setBVoice(bVoices.find((v) => v.id === currentVoiceId)?.id || bVoices[0].id);
    }
  }, [bEngine, bVoices, currentVoiceId]);

  const buildReq = (engineId: LocalEngineId, voice: Voice, seed: number): api.GenParams => {
    const p = synthParams;
    const params = localParams[engineId] || providerParamDefaults(engineId);
    if (providerById(engineId)?.builtin) {
      return {
        voice_id: voice.id,
        text,
        instruct: buildExpressionInstruct(chips, customInstruct),
        seed,
        speed: p.speed,
        top_k: p.topK,
        flow_steps: p.flowSteps,
        max_ratio: p.maxRatio,
        min_ratio: p.minRatio,
        sent_min_len: p.sentMinLen,
        sentence_pause: p.sentencePause,
        text_frontend: p.textFrontend,
        fixed_sentence_seed: p.fixedSentenceSeed,
        lang: p.lang,
        timestamps: false,
        stream: false,
        engine: engineId,
      };
    }
    return buildProviderRequest(
      engineId,
      text,
      voice,
      params,
      { ...p, seed, stream: false, timestamps: false },
    ) as api.GenParams;
  };

  const synthSide = (req: api.GenParams): Promise<SynthResult> => {
    const t0 = performance.now();
    return new Promise<SynthResult>((resolve, reject) => {
      const chunks: Int16Array[] = [];
      let rate = 0;
      let err = '';
      let done = false;
      let fatal: Error | null = null;
      const handle = api.streamTts(req, {
        onStart: (sr) => { if (sr > 0) rate = sr; },
        onChunk: (pcm) => { chunks.push(pcm); },
        onDone: () => { done = true; },
        onError: (msg) => { err = msg || '合成失败'; },
      });
      handleRef.current = handle;
      void handle.promise.then(() => {
        if (handleRef.current === handle) handleRef.current = null;
        const elapsed = (performance.now() - t0) / 1000;
        if (fatal) { reject(fatal); return; }
        if (err) { reject(new Error(err)); return; }
        if (!done) { reject(new Error('连接中断')); return; }
        if (!chunks.length) { reject(new Error('模型没有返回音频')); return; }
        resolve({ chunks, rate: rate || 24000, elapsed });
      });
    }).catch((e) => { throw e; });
  };

  const describe = async (engineId: LocalEngineId, voice: Voice, res: SynthResult, runId: number): Promise<SideState> => {
    const blob = buildWavBlob(res.chunks, res.rate);
    const decoded = await decodeMono(blob);
    const q = measureAudio(decoded.samples, decoded.rate);
    const issues = qualityIssues(q, 0, 600).map((i) => qualityIssueLabel(i, 600));
    const grade = qualityGrade(qualityIssues(q, 0, 600));
    const url = URL.createObjectURL(blob);
    urlsRef.current.push(url);
    if (!mountedRef.current || runIdRef.current !== runId) {
      try { URL.revokeObjectURL(url); } catch { /* noop */ }
      return { status: 'idle' };
    }
    return {
      status: 'done',
      url,
      elapsed: res.elapsed,
      duration: q.duration,
      rate: q.rate,
      rtf: res.elapsed / Math.max(0.001, q.duration),
      grade: qualityGradeLabel(grade),
      issues,
      voiceName: voice.name,
    };
  };

  const start = async () => {
    setError('');
    if (!text.trim()) { setError('先输入要对比的文本'); return; }
    if (!serverOnline) { setError('推理服务离线，先启动后端'); return; }
    if (!aEngine || !bEngine) { setError('至少需要两个可用的本地引擎'); return; }
    if (aEngine === bEngine) { setError('请选择两个不同的本地引擎'); return; }
    const va = aVoices.find((v) => v.id === aVoice);
    const vb = bVoices.find((v) => v.id === bVoice);
    if (!va || !vb) { setError('所选引擎缺少可用音色'); return; }

    runIdRef.current += 1;
    const runId = runIdRef.current;
    revokeUrls();
    setRunning(true);
    setARes({ status: 'idle' });
    setBRes({ status: 'idle' });
    const seed = synthParams.seed ?? Math.floor(Math.random() * 1e8);

    const sides: { id: LocalEngineId; voice: Voice; set: (s: SideState) => void }[] = [
      { id: aEngine, voice: va, set: setARes },
      { id: bEngine, voice: vb, set: setBRes },
    ];
    for (const side of sides) {
      if (!mountedRef.current || runIdRef.current !== runId) break;
      side.set({ status: 'running', voiceName: side.voice.name });
      try {
        const res = await synthSide(buildReq(side.id, side.voice, seed));
        if (!mountedRef.current || runIdRef.current !== runId) break;
        side.set(await describe(side.id, side.voice, res, runId));
      } catch (e) {
        if (!mountedRef.current || runIdRef.current !== runId) break;
        side.set({ status: 'error', error: (e as Error).message || '合成失败', voiceName: side.voice.name });
      }
    }
    if (mountedRef.current && runIdRef.current === runId) setRunning(false);
  };

  const stop = () => {
    runIdRef.current += 1;
    handleRef.current?.cancel();
    handleRef.current = null;
    setRunning(false);
    setARes((s) => (s.status === 'running' ? { status: 'error', error: '已取消', voiceName: s.voiceName } : s));
    setBRes((s) => (s.status === 'running' ? { status: 'error', error: '已取消', voiceName: s.voiceName } : s));
  };

  const engineLabel = (id: LocalEngineId): string => {
    if (!id) return '未选择';
    const info = localEngines.find((e) => e.id === id);
    const st = providerStateText(id, info);
    return st ? `${providerName(id)} · ${st}` : providerName(id);
  };

  const renderSide = (tag: 'A' | 'B', engineId: LocalEngineId, setEngine: (id: LocalEngineId) => void,
    list: Voice[], voiceId: string, setVoiceId: (id: string) => void, st: SideState) => (
    <div className="ab-side">
      <div className="ab-side-head">
        <span className={`ab-badge ${tag === 'A' ? 'a' : 'b'}`}>{tag}</span>
        <select
          className="ab-select"
          aria-label={`对比引擎 ${tag}`}
          value={engineId}
          disabled={running}
          onChange={(e) => { setEngine(e.target.value); }}
        >
          {LOCAL_PROVIDER_IDS.map((id) => {
            const info = localEngines.find((e) => e.id === id);
            const ok = isProviderUsable(id, info);
            return (
              <option key={id} value={id} disabled={!ok || (tag === 'A' ? id === bEngine : id === aEngine)}>
                {engineLabel(id)}
              </option>
            );
          })}
        </select>
      </div>
      <div className="ab-side-row">
        <span>音色</span>
        <select
          className="ab-select"
          aria-label={`对比音色 ${tag}`}
          value={voiceId}
          disabled={running || !list.length}
          onChange={(e) => setVoiceId(e.target.value)}
        >
          {!list.length && <option value="">没有可用音色</option>}
          {list.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </div>
      <div className="ab-result">
        {st.status === 'idle' && <div className="ab-ph">等待对比</div>}
        {st.status === 'running' && (
          <div className="ab-ph running"><Loader2 size={16} className="spin" />正在合成…</div>
        )}
        {st.status === 'error' && <div className="ab-err">{st.error || '合成失败'}</div>}
        {st.status === 'done' && (
          <>
            {st.url && <audio className="ab-audio" controls src={st.url} />}
            <div className="ab-stats">
              <span>耗时 <b>{st.elapsed?.toFixed(1)} s</b></span>
              <span>时长 <b>{st.duration?.toFixed(2)} s</b></span>
              <span>实时率 <b>{st.rtf?.toFixed(2)}</b></span>
              <span>采样率 <b>{Math.round(st.rate || 0)} Hz</b></span>
            </div>
            <div className="ab-grade-row">
              <span className={`ab-grade ${st.grade === '良好' ? 'good' : st.grade === '一般' ? 'fair' : 'poor'}`}>{st.grade}</span>
              {st.issues?.map((it) => <span key={it} className="ab-issue">{it}</span>)}
            </div>
          </>
        )}
      </div>
    </div>
  );

  const canRun = !!text.trim() && !!aEngine && !!bEngine && aEngine !== bEngine && !!aVoices.length && !!bVoices.length;

  return (
    <ModalMask
      className="ovl-mask dialog-ovl no-chain"
      onClose={() => { if (!running) onClose(); }}
      onClick={() => { if (!running) onClose(); }}
    >
      <div
        className="params-modal compare-modal"
        role="dialog"
        aria-modal="true"
        aria-label="A/B 对比"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><ArrowLeftRight size={18} /></span>
          <b>A/B 对比</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={() => { if (running) stop(); onClose(); }}>
            <X size={18} />
          </button>
        </div>
        <div className="params-modal-body compare-body no-chain">
          <div className="ab-text">{text.trim() || '先输入要对比的文本'}</div>
          <div className="ab-grid">
            {renderSide('A', aEngine, setAEngine, aVoices, aVoice, setAVoice, aRes)}
            {renderSide('B', bEngine, setBEngine, bVoices, bVoice, setBVoice, bRes)}
          </div>
          {error && <div className="ab-err">{error}</div>}
          <div className="ab-actions">
            {!running ? (
              <button className="cs-primary" disabled={!canRun || !serverOnline} onClick={() => void start()}>
                <Play size={16} />开始对比
              </button>
            ) : (
              <button className="cs-primary" onClick={stop}>
                <Square size={16} />停止
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalMask>
  );
}
