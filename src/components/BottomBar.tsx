import { useEffect, useRef, useState } from 'react';
import {
  ChevronUp, PenLine, Play, Pause, AudioWaveform, Download, History as HistoryIcon, Check, Maximize2,
} from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { CAT_LABELS } from '../types';
import { canSynthesize, cloudEngineShort, cloudVoiceName } from '../cloud/engines';
import { cloudServiceGate } from '../cloud/service';
import { hashHue } from '../cloud/voiceMeta';
import { CloudVoicePicker } from './CloudVoicePicker';

const BARS = 48;

/**
 * Docked player + one-line composer.
 *
 * The bar is where you already are, so it has to be able to *finish* the job:
 * the field is a real input (type, press Enter), and the filled button at its
 * right edge starts or stops synthesis on the spot. The expand button next to
 * it opens 合成工作台 when you need the voice list, the tone chips or the
 * inference knobs — those do not fit on one 52px line.
 */
export function BottomBar() {
  const {
    setView,
    voices, currentVoiceId, selectVoice, text, setText, chips,
    status, genProgress, genTotal, setHistoryOpen, serverOnline,
    engine, cloud, volcParams, aliParams, minimaxParams,
    cloudCatalogs, loadCloudCatalog,
    waveBars, liveBars, playedRatio, timeLabel, paused, hasAudio,
    generate, togglePlay, replay, downloadWav,
    synthMode, vcSource, vcUploading, runVc,
  } = useStudio();

  const voice = voices.find((v) => v.id === currentVoiceId) || voices[0];
  const [voicePopOpen, setVoicePopOpen] = useState(false);
  const voicePopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!voicePopOpen) return;
    const close = (e: MouseEvent) => {
      if (voicePopRef.current && !voicePopRef.current.contains(e.target as Node)) setVoicePopOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setVoicePopOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [voicePopOpen]);

  const generating = status === 'generating';
  const playing = status === 'playing';

  const popSections = [
    { id: 'mine', label: '我的克隆 · 收藏', items: voices.filter((v) => v.source === 'user' || v.favorite) },
    { id: 'hot', label: CAT_LABELS.hot, items: voices.filter((v) => v.cat === 'hot' && v.source === 'preset') },
    { id: 'dialect', label: CAT_LABELS.dialect, items: voices.filter((v) => v.cat === 'dialect') },
    { id: 'lang', label: CAT_LABELS.lang, items: voices.filter((v) => v.cat === 'lang') },
    { id: 'emo', label: CAT_LABELS.emo, items: voices.filter((v) => v.cat === 'emo') },
  ].filter((s) => s.items.length > 0);

  const isVc = synthMode === 'vc';

  // R7: the dock is the only place a cloud-only user can start a run, so its
  // voice chip and hint have to describe the cloud engine, not the local pick.
  const cloudEngine = engine === 'volc' || engine === 'ali' || engine === 'minimax' ? engine : null;
  const cloudVoiceId = engine === 'volc'
    ? volcParams.voiceId
    : engine === 'ali' ? aliParams.voice
      : engine === 'minimax' ? minimaxParams.voiceId : '';
  const cloudKeySet = cloudEngine !== null && !!cloud?.secrets[cloudEngine]?.set;
  const cloudCatalog = cloudEngine ? cloudCatalogs[cloudEngine] : undefined;
  const cloudGate = cloudEngine ? cloudServiceGate(cloudEngine, cloud, cloudCatalog) : null;
  const cloudReady = cloudGate?.state === 'ready';
  const [cloudPickOpen, setCloudPickOpen] = useState(false);

  useEffect(() => {
    if (!cloudEngine || !cloudKeySet || cloudCatalog) return;
    void loadCloudCatalog(cloudEngine);
  }, [cloudEngine, cloudKeySet, cloudCatalog, loadCloudCatalog]);

  const cloudLabel = cloudGate?.state === 'checking'
    ? '验证中'
    : cloudGate?.state === 'error' ? '服务不可用' : '未接入';
  const barName = cloudEngine
    ? (cloudReady ? cloudVoiceName(cloudEngine, cloudVoiceId) : `${cloudEngineShort(cloudEngine)} · ${cloudLabel}`)
    : voice?.name;
  const barTags = cloudEngine
    ? (cloudReady ? [cloudEngineShort(cloudEngine)] : ['API Key 未接入'])
    : voice?.tags ?? [];
  const barHue = cloudEngine
    ? (cloudReady ? hashHue(cloudVoiceId) : hashHue(cloudEngine))
    : voice?.hue ?? 18;
  const canGenerate = isVc
    ? (generating || (!!vcSource && !vcUploading && serverOnline))
    : canSynthesize({ engine, serverOnline, cloud })
      && (cloudEngine === null || cloudReady)
      && (text.trim().length > 0 || generating);
  const sendTitle = isVc
    ? generating
      ? '停止转换'
      : vcUploading
        ? '正在解析源语音'
        : !vcSource
          ? '先添加一段源语音'
          : !serverOnline
            ? '后端未连接'
            : '开始转换'
    : generating
      ? '停止合成'
      : engine === 'local'
        ? (serverOnline ? '开始合成' : '后端未连接')
        : cloudGate?.state === 'ready'
          ? '开始合成'
          : cloudGate?.message ?? '正在读取云端设置…';

  return (
    <div className="cs-bar">
      {(voice || cloudEngine) && (
        <div className="cs-cur-wrap" ref={voicePopRef}>
          <button
            className={`cs-cur ${voicePopOpen ? 'open' : ''}`}
            aria-label={cloudEngine ? (cloudReady ? '切换云端音色' : '打开合成工作台接入 API') : '切换音色'}
            aria-haspopup={cloudEngine && !cloudReady ? undefined : 'listbox'}
            aria-expanded={cloudEngine ? undefined : voicePopOpen}
            onClick={() => {
              if (!cloudEngine) { setVoicePopOpen(!voicePopOpen); return; }
              if (cloudReady) setCloudPickOpen(true);
              else setView('synth');
            }}
          >
            <span className="cs-cover cs-cover-sm" style={coverTint(barHue)}>
              <CoverArt name={barName ?? ''} hue={barHue} kind={cloudEngine ? 'rings' : voice?.art ?? 'rings'} />
            </span>
            <span className="cs-cur-meta">
              <b>{barName}</b>
              <span>{barTags.join(' · ')}</span>
            </span>
            <ChevronUp size={18} className="cs-cur-chevron" />
          </button>
          {voicePopOpen && !cloudEngine && (
            <div className="cs-voice-pop" role="listbox" aria-label="音色列表">
              <div className="cs-voice-pop-head">
                <b>切换音色</b>
                <span>{voices.length} 个</span>
              </div>
              <div className="cs-voice-pop-list">
                {popSections.map((sec) => (
                  <div key={sec.id} className="cs-voice-pop-sec">
                    <div className="cs-voice-pop-sec-head">{sec.label}</div>
                    {sec.items.map((v) => (
                      <button
                        key={v.id}
                        role="option"
                        aria-selected={v.id === currentVoiceId}
                        className={`cs-vitem ${v.id === currentVoiceId ? 'active' : ''}`}
                        onClick={() => { selectVoice(v.id); setVoicePopOpen(false); }}
                      >
                        <span className="cs-vitem-cover" style={coverTint(v.hue)}>
                          <CoverArt name={v.name} hue={v.hue} kind={v.art} />
                        </span>
                        <span className="cs-vitem-meta">
                          <b>{v.name}</b>
                          <span>{v.tags.join(' · ')}</span>
                        </span>
                        {v.id === currentVoiceId && <Check size={18} className="cs-vitem-check" />}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {cloudPickOpen && cloudEngine && cloudReady && (
        <CloudVoicePicker onClose={() => setCloudPickOpen(false)} />
      )}

      <div className="cs-mid">
        <div className="cs-input">
          {isVc ? <AudioWaveform size={18} /> : <PenLine size={18} />}
          <input
            className="cs-input-field"
            value={isVc ? (vcSource?.name ?? '') : text}
            readOnly={isVc}
            onChange={isVc ? undefined : (e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!canGenerate) return;
                if (isVc) void runVc();
                else void generate();
              }
            }}
            placeholder={isVc ? '语音转语音：先添加一段源语音…' : '写下要合成的文字，回车开始合成…'}
            aria-label={isVc ? '语音转语音源文件' : '要合成的文字'}
            spellCheck={false}
          />
          {!isVc && chips.length > 0 && (
            <span className="cs-input-chips">
              {chips.slice(0, 2).map((c) => <span key={c} className="cs-tag hl">{c}</span>)}
            </span>
          )}
          <button
            className="cs-expand"
            onClick={() => setView('synth')}
            aria-label="展开合成工作台"
            title={isVc ? '展开：源语音、目标音色与转换参数' : '展开：音色、语气与合成参数'}
          >
            <Maximize2 size={18} />
          </button>
          <button
            className={`cs-send ${generating ? 'stop' : ''}`}
            disabled={!canGenerate}
            onClick={() => (isVc ? void runVc() : void generate())}
            aria-label={generating ? (isVc ? '停止转换' : '停止合成') : isVc ? '开始转换' : '开始合成'}
            title={isVc && generating ? '停止转换' : sendTitle}
          >
            {generating ? <span className="sq" /> : <AudioWaveform size={20} />}
          </button>
        </div>
      </div>

      <div className="cs-out">
        <button id="cs-play" className={paused || !playing ? 'paused' : ''} disabled={!hasAudio && !playing}
          onClick={playing || paused ? togglePlay : replay} aria-label="播放已合成语音" title="播放已合成语音">
          {playing && !paused ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <div className="cs-wave" aria-hidden="true">
          {waveBars.map((h, i) => {
            let cls = '';
            if (generating) {
              const live = Math.min(BARS, liveBars);
              if (i < live) cls = i >= live - 3 ? 'live' : 'done';
            } else if (playing) {
              cls = i / BARS <= playedRatio ? 'done' : '';
            } else if (hasAudio) {
              cls = 'done';
            }
            const height = generating && i >= Math.min(BARS, liveBars) ? '7%' : `${Math.round(h * 100)}%`;
            return <i key={i} className={cls} style={{ height }} />;
          })}
        </div>
        <span className="cs-time" aria-live="polite">{timeLabel}</span>
        {/* a percentage only exists once there is more than one sentence to
            finish; a single sentence would otherwise sit at a fake 0% */}
        {generating && genTotal > 1 && (
          <span className="cs-gen-badge" aria-label={`已合成 ${genProgress * 100 | 0}%`}>{(genProgress * 100).toFixed(0)}%</span>
        )}
        <button className="cs-iconbtn" onClick={downloadWav} disabled={!hasAudio} aria-label="下载 WAV" title="下载 WAV"><Download size={20} /></button>
        <button className="cs-iconbtn" onClick={() => setHistoryOpen(true)} aria-label="历史队列" title="历史队列"><HistoryIcon size={20} /></button>
      </div>
    </div>
  );
}
