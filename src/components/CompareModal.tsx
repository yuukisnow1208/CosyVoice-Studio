import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Loader2, Play, Square, X } from 'lucide-react';
import { useStudio, voicesForEngine } from '../store';
import {
  LOCAL_PROVIDER_IDS, isProviderNoRef, isProviderUsable,
  providerById, providerName, providerParamDefaults, providerStateText,
} from '../providers';
import { voiceFit } from '../voiceFit';
import { ModalMask } from './ModalMask';
import { Dropdown } from './Dropdown';
import { decodeMono } from '../wav';
import {
  measureAudio, qualityGrade, qualityGradeLabel, qualityIssueLabel, qualityIssues,
} from '../audioQuality';
import { buildTtsPlan, runTtsPlan, type TtsRunPlan } from '../generation/executor';
import type { LocalEngineId, Voice } from '../types';
import { useShallow } from 'zustand/react/shallow';

export interface CompareTakeOption {
  id: string;
  label: string;
  meta?: string;
}

interface AudioResult {
  url: string;
  duration: number;
  rate: number;
  elapsed?: number;
  rtf?: number;
  grade?: string;
  issues?: string[];
  title: string;
  meta: string;
}

type SideKey = 'a' | 'b';

function toWavBlob(src: Uint8Array | Blob): Blob {
  if (typeof Blob !== 'undefined' && src instanceof Blob) return src;
  return new Blob([src as unknown as BlobPart], { type: 'audio/wav' });
}

export function CompareModal({
  onClose,
  text,
  takes,
  loadAudio,
}: {
  onClose: () => void;
  text?: string;
  takes?: CompareTakeOption[];
  loadAudio?: (takeId: string) => Promise<Uint8Array | Blob | null>;
}) {
  const takeMode = Array.isArray(takes);
  const synthText = useStudio((s) => s.text);
  const shownText = takeMode ? (text || '') : synthText;
  const {
    voices, localEngines, localEngine, currentVoiceId, localParams, synthParams,
    chips, customInstruct, serverOnline,
  } = useStudio(useShallow((s) => ({
    voices: s.voices, localEngines: s.localEngines, localEngine: s.localEngine,
    currentVoiceId: s.currentVoiceId, localParams: s.localParams, synthParams: s.synthParams,
    chips: s.chips, customInstruct: s.customInstruct, serverOnline: s.serverOnline,
  })));

  const usable = useMemo(
    () => LOCAL_PROVIDER_IDS.filter((id) => isProviderUsable(id, localEngines.find((e) => e.id === id))),
    [localEngines],
  );
  const usableKey = usable.join(',');

  const pickDefaultEngine = (): LocalEngineId => {
    if (usable.includes(localEngine)) return localEngine;
    return usable[0] || localEngine;
  };

  const [aEngine, setAEngine] = useState<LocalEngineId>(() => pickDefaultEngine());
  const [bEngine, setBEngine] = useState<LocalEngineId>(() => pickDefaultEngine());
  const [aVoice, setAVoice] = useState('');
  const [bVoice, setBVoice] = useState('');
  const [takeA, setTakeA] = useState<string>(() => takes?.[0]?.id || '');
  const [takeB, setTakeB] = useState<string>(() => takes?.[1]?.id || takes?.[0]?.id || '');

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [results, setResults] = useState<{ a?: AudioResult; b?: AudioResult }>({});
  const [order, setOrder] = useState<SideKey[]>([]);
  const [revealed, setRevealed] = useState(false);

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
    if (!usable.includes(aEngine)) setAEngine(pickDefaultEngine());
    if (!usable.includes(bEngine)) setBEngine(pickDefaultEngine());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usableKey]);

  const takeKey = (takes || []).map((t) => t.id).join(',');
  useEffect(() => {
    if (!takeMode) return;
    const list = takes || [];
    if (!list.length) { setTakeA(''); setTakeB(''); return; }
    setTakeA((prev) => (list.some((t) => t.id === prev) ? prev : list[0].id));
    setTakeB((prev) => {
      if (list.some((t) => t.id === prev)) return prev;
      return list[1]?.id || list[0].id;
    });
    setResults({});
    setOrder([]);
    setRevealed(false);
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takeMode, takeKey]);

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
    const duplicateSameEngine = bEngine === aEngine && bVoices.length > 1 && bVoice === aVoice;
    if (!bVoices.some((v) => v.id === bVoice) || duplicateSameEngine) {
      const preferred = (duplicateSameEngine ? bVoices.find((v) => v.id !== aVoice) : undefined)
        || bVoices.find((v) => v.id === currentVoiceId && (bEngine !== aEngine || v.id !== aVoice))
        || bVoices.find((v) => bEngine !== aEngine || v.id !== aVoice)
        || bVoices[0];
      setBVoice(preferred.id);
    }
  }, [bEngine, bVoices, currentVoiceId, aVoice, aEngine]);

  const engineLabel = (id: LocalEngineId): string => {
    if (!id) return '未选择';
    const info = localEngines.find((e) => e.id === id);
    const st = providerStateText(id, info);
    return st ? `${providerName(id)} · ${st}` : providerName(id);
  };

  const describeBlob = async (
    blob: Blob,
    elapsed: number | undefined,
    title: string,
    meta: string,
  ): Promise<AudioResult> => {
    const url = URL.createObjectURL(blob);
    urlsRef.current.push(url);
    let duration = 0;
    let rate = 0;
    let grade: string | undefined;
    let issues: string[] | undefined;
    let rtf: number | undefined;
    try {
      const decoded = await decodeMono(blob);
      const q = measureAudio(decoded.samples, decoded.rate);
      duration = q.duration;
      rate = q.rate;
      const list = qualityIssues(q, 0, 600);
      issues = list.map((i) => qualityIssueLabel(i, 600));
      grade = qualityGradeLabel(qualityGrade(list));
      if (elapsed !== undefined) rtf = elapsed / Math.max(0.001, duration);
    } catch { /* keep playable audio even when analysis fails */ }
    return { url, duration, rate, elapsed, rtf, grade, issues, title, meta };
  };

  const makePlan = (engineId: LocalEngineId, voice: Voice, seed: number): TtsRunPlan => {
    const params = localParams[engineId] || providerParamDefaults(engineId);
    return buildTtsPlan({
      engine: 'local',
      localEngine: engineId,
      text: (synthText || '').trim(),
      voice,
      synthParams: { ...synthParams, seed },
      localParams: params,
      chips,
      customInstruct,
      localStream: false,
      cloudParams: {},
      sampleRateHint: providerById(engineId)?.sample_rate,
      sourceSeed: seed,
      context: {},
    });
  };

  const runOnce = async (plan: TtsRunPlan) => {
    const run = runTtsPlan(plan);
    handleRef.current = run;
    try {
      return await run.promise;
    } finally {
      if (handleRef.current === run) handleRef.current = null;
    }
  };

  const start = async () => {
    setError('');
    if (running) return;
    if (takeMode) {
      if (!takeA || !takeB) { setError('至少需要两个 take'); return; }
      if (takeA === takeB) { setError('请选择两个不同的 take'); return; }
      if (!loadAudio) { setError('无法读取 take 音频'); return; }
    } else {
      if (!synthText.trim()) { setError('先输入要对比的文本'); return; }
      if (!serverOnline) { setError('推理服务离线，先启动后端'); return; }
      if (!aEngine || !bEngine) { setError('至少需要一个可用的本地引擎'); return; }
      const va = aVoices.find((v) => v.id === aVoice);
      const vb = bVoices.find((v) => v.id === bVoice);
      if (!va || !vb) { setError('所选引擎缺少可用音色'); return; }
    }

    runIdRef.current += 1;
    const runId = runIdRef.current;
    revokeUrls();
    setResults({});
    setOrder([]);
    setRevealed(false);
    setRunning(true);
    setProgress(takeMode ? '正在加载音频…' : '正在生成 0/2…');

    try {
      let a: AudioResult;
      let b: AudioResult;
      if (takeMode) {
        const list = takes || [];
        const optA = list.find((t) => t.id === takeA);
        const optB = list.find((t) => t.id === takeB);
        const [bytesA, bytesB] = await Promise.all([
          loadAudio!(takeA),
          loadAudio!(takeB),
        ]);
        if (!mountedRef.current || runIdRef.current !== runId) return;
        if (!bytesA || !bytesB) throw new Error('音频文件缺失或已损坏');
        setProgress('正在分析音频…');
        a = await describeBlob(toWavBlob(bytesA), undefined, optA?.label || 'Take A', optA?.meta || '');
        b = await describeBlob(toWavBlob(bytesB), undefined, optB?.label || 'Take B', optB?.meta || '');
      } else {
        const va = aVoices.find((v) => v.id === aVoice)!;
        const vb = bVoices.find((v) => v.id === bVoice)!;
        const seed = synthParams.seed ?? Math.floor(Math.random() * 1e8);
        const resA = await runOnce(makePlan(aEngine, va, seed));
        if (!mountedRef.current || runIdRef.current !== runId) return;
        setProgress('正在生成 1/2…');
        const resB = await runOnce(makePlan(bEngine, vb, seed));
        if (!mountedRef.current || runIdRef.current !== runId) return;
        setProgress('正在分析音频…');
        a = await describeBlob(
          resA.blob,
          resA.elapsedSec,
          `原 A · ${engineLabel(aEngine)}`,
          va.name,
        );
        b = await describeBlob(
          resB.blob,
          resB.elapsedSec,
          `原 B · ${engineLabel(bEngine)}`,
          vb.name,
        );
      }
      if (!mountedRef.current || runIdRef.current !== runId) return;
      const nextOrder: SideKey[] = Math.random() < 0.5 ? ['a', 'b'] : ['b', 'a'];
      setResults({ a, b });
      setOrder(nextOrder);
      setRevealed(false);
      setProgress('');
    } catch (e) {
      if (!mountedRef.current || runIdRef.current !== runId) return;
      const message = (e as Error)?.message || '对比失败';
      if (message !== '已取消') setError(message);
      setResults({});
      setOrder([]);
    } finally {
      if (mountedRef.current && runIdRef.current === runId) setRunning(false);
    }
  };

  const stop = () => {
    runIdRef.current += 1;
    handleRef.current?.cancel();
    handleRef.current = null;
    setRunning(false);
    setProgress('');
    revokeUrls();
    setResults({});
    setOrder([]);
  };

  const takeOptions = useMemo(
    () => (takes || []).map((t) => ({
      value: t.id,
      label: t.meta ? `${t.label} · ${t.meta}` : t.label,
    })),
    [takes],
  );
  const optionsA = useMemo(
    () => takeOptions.map((o) => ({ ...o, disabled: o.value === takeB })),
    [takeOptions, takeB],
  );
  const optionsB = useMemo(
    () => takeOptions.map((o) => ({ ...o, disabled: o.value === takeA })),
    [takeOptions, takeA],
  );

  const canRun = takeMode
    ? !running && !!takeA && !!takeB && takeA !== takeB && !!loadAudio
    : !running && !!synthText.trim() && !!serverOnline && !!aEngine && !!bEngine
      && !!aVoices.length && !!bVoices.length;

  const renderSetupSide = (tag: 'A' | 'B', engineId: LocalEngineId, setEngine: (id: LocalEngineId) => void,
    list: Voice[], voiceId: string, setVoiceId: (id: string) => void) => (
    <div className="ab-side ab-pick-side">
      <div className="ab-side-head">
        <span className={`ab-badge ${tag === 'A' ? 'a' : 'b'}`}>{tag}</span>
        <select
          className="ab-select"
          aria-label={`对比引擎 ${tag}`}
          value={engineId}
          disabled={running}
          onChange={(e) => setEngine(e.target.value as LocalEngineId)}
        >
          {LOCAL_PROVIDER_IDS.map((id) => {
            const ok = usable.includes(id);
            return (
              <option key={id} value={id} disabled={!ok}>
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
    </div>
  );

  const renderResult = (src: SideKey, idx: number) => {
    const r = results[src];
    if (!r) return null;
    const slot = idx === 0 ? 'a' : 'b';
    return (
      <div className="ab-side ab-result-side" key={src}>
        <div className="ab-side-head">
          <span className={`ab-badge ${slot}`}>{idx + 1}</span>
          <b className="ab-result-title">{revealed ? r.title : `音频 ${idx + 1}`}</b>
          {!revealed && <span className="ab-blind-tag">盲测</span>}
        </div>
        <audio
          className="ab-audio"
          controls
          src={r.url}
          onEnded={() => setRevealed(true)}
        />
        <div className="ab-stats">
          <span>时长 <b>{r.duration.toFixed(2)} s</b></span>
          <span>采样率 <b>{Math.round(r.rate)} Hz</b></span>
          {r.elapsed !== undefined && <span>耗时 <b>{r.elapsed.toFixed(1)} s</b></span>}
          {r.rtf !== undefined && <span>实时率 <b>{r.rtf.toFixed(2)}</b></span>}
        </div>
        {r.grade && (
          <div className="ab-grade-row">
            <span className={`ab-grade ${r.grade === '良好' ? 'good' : r.grade === '一般' ? 'fair' : 'poor'}`}>{r.grade}</span>
            {r.issues?.map((it) => <span key={it} className="ab-issue">{it}</span>)}
          </div>
        )}
        <div className={`ab-identity ${revealed ? '' : 'hidden'}`}>
          {revealed ? (r.meta || r.title) : '播放后揭示'}
        </div>
      </div>
    );
  };

  const hasResults = !!results.a && !!results.b && order.length === 2;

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
          {shownText.trim() && <div className="ab-text">{shownText.trim()}</div>}
          {takeMode ? (
            <div className="ab-grid ab-pick-grid">
              <div className="ab-side ab-pick-side">
                <div className="ab-side-head">
                  <span className="ab-badge a">A</span>
                  <b>Take A</b>
                </div>
                <Dropdown
                  value={takeA}
                  options={optionsA}
                  onChange={setTakeA}
                  ariaLabel="选择 Take A"
                  disabled={running}
                />
              </div>
              <div className="ab-side ab-pick-side">
                <div className="ab-side-head">
                  <span className="ab-badge b">B</span>
                  <b>Take B</b>
                </div>
                <Dropdown
                  value={takeB}
                  options={optionsB}
                  onChange={setTakeB}
                  ariaLabel="选择 Take B"
                  disabled={running}
                />
              </div>
            </div>
          ) : (
            <div className="ab-grid ab-pick-grid">
              {renderSetupSide('A', aEngine, setAEngine, aVoices, aVoice, setAVoice)}
              {renderSetupSide('B', bEngine, setBEngine, bVoices, bVoice, setBVoice)}
            </div>
          )}

          {running && (
            <div className="ab-running">
              <Loader2 size={16} className="spin" />
              <span>{progress || '正在准备…'}</span>
            </div>
          )}

          {hasResults && (
            <div className="ab-grid ab-result-grid">
              {order.map((src, idx) => renderResult(src, idx))}
            </div>
          )}

          {error && <div className="ab-err">{error}</div>}
          <div className="ab-actions">
            {running ? (
              <button className="cs-primary" onClick={stop}>
                <Square size={16} />停止
              </button>
            ) : (
              <button className="cs-primary" disabled={!canRun} onClick={() => void start()}>
                <Play size={16} />开始对比
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalMask>
  );
}
