import { useEffect, useRef, useState } from 'react';
import {
  Upload, Mic, Square, Loader2, FileAudio, Trash2, RefreshCw, TriangleAlert, Scissors, Info,
} from 'lucide-react';
import { useStudio } from '../store';
import { HelpTip } from './HelpTip';
import { useShallow } from 'zustand/react/shallow';

const fmtDur = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`;
};

/**
 * Source-audio half of the 语音转语音 sub-page. The backend owns decode,
 * resampling and the segment plan; this card only collects a file or a
 * recording, previews it and shows what the plan will do.
 */
export function VcSourceCard() {
  const { vcSource, vcUploading, vcError, loadVcSource, clearVcSource, status, engine } = useStudio(useShallow((s) => ({ vcSource: s.vcSource, vcUploading: s.vcUploading, vcError: s.vcError, loadVcSource: s.loadVcSource, clearVcSource: s.clearVcSource, status: s.status, engine: s.engine })));
  const generating = status === 'generating';
  const cloudVc = engine !== 'local';
  const [over, setOver] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [recError, setRecError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRef = useRef(false);
  const mountedRef = useRef(true);
  const recStartingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardRef.current = true;
      try { mediaRef.current?.stop(); } catch { /* already stopped */ }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (!recording) return;
    const t0 = Date.now();
    setRecSecs(0);
    const tick = setInterval(() => setRecSecs((Date.now() - t0) / 1000), 200);
    return () => clearInterval(tick);
  }, [recording]);

  const acceptFile = (f: File) => {
    if (generating || vcUploading || recording) return;
    setRecError('');
    void loadVcSource(f);
  };

  const startRec = async () => {
    if (generating || vcUploading || recording || recStartingRef.current) return;
    recStartingRef.current = true;
    setRecError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      discardRef.current = false;
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        mediaRef.current = null;
        if (!mountedRef.current || discardRef.current) return;
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        void loadVcSource(new File([blob], 'recording.webm', { type: 'audio/webm' }));
      };
      mediaRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      mediaRef.current = null;
      setRecError('无法访问麦克风，请检查系统权限');
    } finally {
      recStartingRef.current = false;
    }
  };

  const stopRec = () => {
    try { mediaRef.current?.stop(); } catch { /* already stopped */ }
    setRecording(false);
  };

  const busy = vcUploading;
  const hasSource = !!vcSource;

  return (
    <section className="synth-card synth-composer vc-source-card">
      <div className="synth-card-head">
        <span className="synth-card-icon"><FileAudio size={18} /></span>
        <b>源语音</b>
        {hasSource ? (
          <span className="synth-count">{fmtDur(vcSource.duration)} · {vcSource.segments.length} 段</span>
        ) : (
          <span className="synth-count">2 秒 – 10 分钟</span>
        )}
        <HelpTip
          label="源语音：查看说明"
          text={cloudVc
            ? '上传或录一段语音。云端转换会先逐段识别文字，再用云端音色重新朗读，并按原时间轴拼回停顿：保留内容与停顿，不保留原韵律和情绪。'
            : '上传或录一段语音，保留原来的语气、停顿和内容，只把音色换成右侧选中的目标音色。模型单次最多处理 30 秒，超过 30 秒会先在音量最低的静音处切开，逐段转换后再无缝拼接。'}
        />
      </div>

      {!hasSource ? (
        <div
          className={`vc-drop ${over ? 'over' : ''} ${recording ? 'recording' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) acceptFile(f);
          }}
        >
          {busy ? (
            <div className="vc-drop-center">
              <Loader2 size={28} className="vc-spin" />
              <b>正在解析源语音…</b>
              <span>长音频需要先转码并计算切段位置</span>
            </div>
          ) : recording ? (
            <div className="vc-drop-center">
              <span className="vc-rec-dot" aria-hidden="true" />
              <b>正在录音 · {fmtDur(recSecs)}</b>
              <span>说完后再点一次停止，录音会自动进入转换</span>
              <button className="rec-btn recording" onClick={stopRec}>
                <Square size={18} />停止录音
              </button>
            </div>
          ) : (
            <div className="vc-drop-center">
              <Upload size={30} />
              <b>拖入一段语音，或从文件 / 麦克风添加</b>
              <span>
                支持 WAV、MP3、M4A、OGG、WEBM。超过 30 秒会自动按静音切段，
                每段转换后无缝拼接。
              </span>
              <div className="vc-drop-actions">
                <button className="cs-tonal" onClick={() => fileRef.current?.click()}>
                  <Upload size={18} />选择文件
                </button>
                <button className="rec-btn" onClick={() => void startRec()}>
                  <Mic size={18} />麦克风录制
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="vc-source-loaded">
          <div className="vc-source-name-row">
            <span className="vc-source-badge"><FileAudio size={16} /></span>
            <div className="vc-source-name">
              <b title={vcSource.name}>{vcSource.name}</b>
              <span>{fmtDur(vcSource.duration)} · {vcSource.segments.length} 段</span>
            </div>
            <button
              className="cs-iconbtn sm"
              aria-label="移除源语音"
              title="移除"
              disabled={generating}
              onClick={clearVcSource}
            >
              <Trash2 size={17} />
            </button>
          </div>

          <audio
            key={vcSource.sourceId}
            className="vc-audio-preview"
            src={vcSource.url}
            controls
            preload="metadata"
          />

          <div className="vc-plan">
            <div className="vc-plan-head">
              <Scissors size={15} />
              <b>切段计划</b>
              <span>{vcSource.segments.length > 1 ? '逐段转换后拼接' : '单段转换'}</span>
            </div>
            <div className="vc-timeline" aria-hidden="true">
              {vcSource.segments.map((s, i) => (
                <i
                  key={i}
                  className={s.hardSplit ? 'hard' : ''}
                  style={{ flexGrow: Math.max(0.1, s.end - s.start) }}
                  title={`第 ${i + 1} 段 ${fmtDur(s.start)} – ${fmtDur(s.end)}${s.hardSplit ? '（硬切）' : ''}`}
                />
              ))}
            </div>
            <p>
              {cloudVc
                ? `${vcSource.segments.length} 段将逐段识别并重新朗读，再按原时间轴拼回停顿。`
                : vcSource.segments.length > 1
                  ? `${vcSource.segments.length} 段均在 30 秒以内，段与段之间会做 10 ms 淡入淡出。`
                  : '源语音在 30 秒以内，将直接转换。'}
            </p>
            {vcSource.segments.some((s) => s.hardSplit) && vcSource.warnings.length === 0 && (
              <div className="vc-warn">
                <TriangleAlert size={15} />
                <span>有段落找不到足够的静音，已按时间硬切，拼接处可能听到轻微断点。</span>
              </div>
            )}
            {vcSource.warnings.length > 0 && (
              <div className="vc-warn">
                <TriangleAlert size={15} />
                <span>{vcSource.warnings.join(' ')}</span>
              </div>
            )}
          </div>

          <div className="vc-keep">
            <span className="vc-keep-icon"><Info size={16} /></span>
            <span>
              <b>{cloudVc ? '保留内容与停顿' : '只换音色，保留语气'}</b>
              <em>
                {cloudVc
                  ? '云端重新朗读，原韵律与情绪不保留；每段会产生一次识别和一次合成调用。'
                  : '内容、停顿和情绪都来自源语音；目标音色只决定声音本身。'}
              </em>
            </span>
          </div>

          {recording && (
            <div className="vc-record-strip">
              <span className="vc-rec-dot" aria-hidden="true" />
              <b>正在录音 · {fmtDur(recSecs)}</b>
              <span>停止后会替换当前源语音</span>
              <button className="rec-btn recording sm" onClick={stopRec}>
                <Square size={15} />停止
              </button>
            </div>
          )}

          {(vcError || recError) && !busy && !recording && (
            <div className="vc-warn err">
              <TriangleAlert size={15} />
              <span>{recError || vcError}</span>
            </div>
          )}

          <div className="vc-source-actions">
            <button
              className="cs-ghost sm"
              disabled={generating || busy}
              onClick={() => fileRef.current?.click()}
            >
              <RefreshCw size={16} />更换文件
            </button>
            <button
              className="cs-ghost sm"
              disabled={generating || busy || recording}
              onClick={() => void startRec()}
            >
              <Mic size={16} />重新录制
            </button>
            {busy && <span className="vc-busy"><Loader2 size={15} className="vc-spin" />正在解析…</span>}
          </div>
        </div>
      )}

      {!hasSource && (recError || vcError) && !busy && !recording && (
        <div className="vc-warn err vc-drop-err">
          <TriangleAlert size={15} />
          <span>{recError || vcError}</span>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="audio/*,.wma,.wmv"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) acceptFile(f);
        }}
      />
    </section>
  );
}
