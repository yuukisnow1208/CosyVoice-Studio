import { useEffect, useRef, useState } from 'react';
import { Upload, Mic, Square, Check, CircleCheck, TriangleAlert, Loader2, Sparkles } from 'lucide-react';
import { useStudio } from '../store';
import * as api from '../api';
import { browserDecodable, toWavFile, trimWavFile } from '../wav';
import { HelpTip } from './HelpTip';

/** Clone endpoint reads at most 30 s; ASR matches that window exactly. */
const ASR_SECONDS = 30;

const STEPS = ['提供声音样本', '核对样本文本', '命名并入库'];

/**
 * 克隆工作台 — a three-step flow with a labelled M3 stepper.
 * The old version showed three anonymous progress bars, which told the user
 * nothing about where they were or what came next.
 */
export function ClonePage() {
  const {
    refreshVoices, setView, selectVoice,
    cloud, refreshCloud, transcribeAudio, cancelTranscribe,
  } = useStudio();
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState('');
  // WMA/WMV containers Chromium cannot decode: after the backend transcodes
  // them this holds the normalized wav that both preview and clone submit use
  const [payload, setPayload] = useState<File | null>(null);
  const [transcoding, setTranscoding] = useState(false);
  const [asrBusy, setAsrBusy] = useState(false);
  const [asrError, setAsrError] = useState('');
  const [asrSetup, setAsrSetup] = useState(false);
  const [asrConfirm, setAsrConfirm] = useState(false);
  const [asrPending, setAsrPending] = useState<string | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const asrReqRef = useRef<string | null>(null);
  // the recognition promise outlives the render that started it, so compare
  // against the latest text rather than the closed-over state
  const promptRef = useRef(promptText);
  promptRef.current = promptText;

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
  };

  useEffect(() => () => {
    const id = asrReqRef.current;
    if (id) void cancelTranscribe(id);
  }, [cancelTranscribe]);

  const acceptFile = async (f: File) => {
    resetAsr();
    setError('');
    setFile(f);
    setPayload(null);
    setAudioUrl(URL.createObjectURL(f));
    setDuration(0);
    if (await browserDecodable(f)) { setStep(2); return; }
    // the browser cannot decode this container: ask the backend (torchaudio →
    // soundfile → ffmpeg) to transcode it; preview and submit then use the wav
    setTranscoding(true);
    try {
      const blob = await api.decodeAudio(f);
      const wav = new File(
        [blob],
        `${f.name.replace(/\.[^.]+$/, '') || 'sample'}.wav`,
        { type: 'audio/wav' },
      );
      setPayload(wav);
      setAudioUrl(URL.createObjectURL(wav));
      setStep(2);
    } catch {
      setFile(null);
      setAudioUrl(null);
      setError('这个格式浏览器与后端都无法解码（后端转码需要电脑装有 ffmpeg）。请先转成 WAV、MP3 或 M4A 再试。');
    } finally {
      setTranscoding(false);
    }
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
  };

  const goCloudSettings = () => {
    setView('settings');
    window.setTimeout(() => {
      document.getElementById('cloud-settings')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 60);
  };

  const startAsr = async (force = false) => {
    if (!file || transcoding || asrBusy) return;
    if (!force && promptText.trim()) {
      setAsrError('');
      setAsrConfirm(true);
      return;
    }
    setAsrConfirm(false);
    setAsrPending(null);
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
    try {
      const src = payload || file;
      let wav = await toWavFile(src, 16000);
      wav = await trimWavFile(wav, ASR_SECONDS);
      const audio = new Uint8Array(await wav.arrayBuffer());
      const res = await transcribeAudio({ reqId, audio, language: '' });
      if (asrReqRef.current !== reqId) return;
      if (!res.ok) {
        setAsrError(res.message);
        setAsrSetup(res.code === 'no_key');
        return;
      }
      const current = promptRef.current;
      if (current !== textAtStart && current.trim()) setAsrPending(res.text);
      else setPromptText(res.text);
    } catch {
      if (asrReqRef.current === reqId) {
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
    if (!file || !promptText.trim()) { setError('请填写与音频一致的文本'); return; }
    if (duration > 0 && duration < 2) { setError('样本太短（不足 2 秒），请提供 3~30 秒的清晰人声'); return; }
    setBusy(true);
    setError('');
    try {
      // normalise to mono 24 kHz WAV in the renderer: clean machines have no
      // ffmpeg, and a browser recording is webm/opus. A backend-transcoded
      // payload is already wav; an original file the browser decodes gets
      // the usual renderer path, an exotic container goes to the server raw.
      let payloadFile = payload || file;
      if (!payload && payloadFile.type !== 'audio/wav') {
        setBusyText('正在转码音频…');
        try {
          payloadFile = await toWavFile(payloadFile);
        } catch {
          /* exotic container the browser can't decode — let the server try */
        }
      }
      setBusyText('正在入库…');
      const v = await api.cloneVoice(payloadFile, promptText, name || '我的音色', tags);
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

  return (
    <div className="clone-wrap">
      <div className="cs-page-head">
        <h1 className="cs-h1">
          克隆工作台
          <HelpTip
            label="克隆工作台：查看说明"
            text="提供一段 3~30 秒的清晰人声和它的文字稿，就能得到一个可以反复使用的音色。文字稿必须与录音内容完全一致，用于对齐声音特征。"
          />
        </h1>
      </div>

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
      <div className="clone-grid">
        <div className="clone-col">
          <div className="clone-card">
            <h3>
              第一步 · 提供声音样本
              <HelpTip
                label="提供声音样本：查看说明"
                text="上传 3~30 秒清晰人声，或直接录音。内容尽量自然、无背景噪音；超过 30 秒会被截断。WMA 等特殊格式会自动经后端转码（电脑需装有 ffmpeg）。"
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
            {duration > 30 && ' · 超过 30 秒会被截断'}
          </p>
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
                  text="输入与音频内容完全一致的文字，用于对齐声音特征。也可以点「自动识别文字」，让云语音识别填写前 30 秒的内容；文字与录音不符会明显降低克隆质量。"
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
                    disabled={!file || transcoding}
                  >
                    <Sparkles size={16} />自动识别文字
                  </button>
                )}
              </div>
            </div>
            <div className="clone-field" style={{ marginBottom: 0 }}>
              <textarea value={promptText} onChange={(e) => setPromptText(e.target.value)}
                placeholder="例如：希望你以后能够做的比我还好呦。" aria-label="样本文本" />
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

            {asrPending && (
              <div className="clone-asr-bar">
                <span title={asrPending}>
                  识别完成「{asrPending.length > 36 ? `${asrPending.slice(0, 36)}…` : asrPending}」，但文本已被修改
                </span>
                <div className="clone-asr-bar-ctl">
                  <button
                    className="cs-tonal sm"
                    onClick={() => { setPromptText(asrPending); setAsrPending(null); }}
                  >
                    使用识别结果
                  </button>
                  <button className="cs-text sm" onClick={() => setAsrPending(null)}>保留当前文本</button>
                </div>
              </div>
            )}

            {asrError && (
              <p className="clone-msg err clone-asr-msg">
                <TriangleAlert size={18} /><span>{asrError}</span>
                {asrSetup && <button className="cs-text" onClick={goCloudSettings}>去设置</button>}
              </p>
            )}

            {!asrError && duration > ASR_SECONDS && (
              <p className="clone-asr-hint">语音识别只读取前 {ASR_SECONDS} 秒，与克隆使用范围一致。</p>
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
          {error && <p className="clone-msg err"><TriangleAlert size={18} />{error}</p>}
          <div className="clone-actions">
            <button className="cs-primary" onClick={submit} disabled={busy || transcoding || !file}>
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
    </div>
  );
}
