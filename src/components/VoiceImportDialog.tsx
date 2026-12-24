import { useEffect, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, FileArchive, Loader2, ShieldCheck, Upload, X,
} from 'lucide-react';
import type { CheckItem, SharePreview } from '../../electron/voiceShareTypes';
import { useStudio } from '../store';
import { ModalMask } from './ModalMask';
import { useShallow } from 'zustand/react/shallow';

type Phase = 'pick' | 'inspecting' | 'report' | 'importing' | 'done';

interface Inspected {
  token: string;
  report: CheckItem[];
  preview: SharePreview;
  duplicate: { id: string; name: string; source: 'user' | 'preset' } | null;
}

/**
 * Import a .cvvoice package. The dialog never trusts the file: it shows the
 * inspection report first and only writes the voice after the user confirms.
 */
export function VoiceImportDialog({ onClose }: { onClose: () => void }) {
  const { refreshVoices, selectVoice } = useStudio(useShallow((s) => ({ refreshVoices: s.refreshVoices, selectVoice: s.selectVoice })));
  const [phase, setPhase] = useState<Phase>('pick');
  const [inspected, setInspected] = useState<Inspected | null>(null);
  const [error, setError] = useState('');
  const [failedChecks, setFailedChecks] = useState<CheckItem[]>([]);
  const [skipCheck, setSkipCheck] = useState(false);
  const [dupAction, setDupAction] = useState<'new' | 'replace'>('new');
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState<{ id: string; name: string } | null>(null);

  const bridge = window.studio?.voiceSharing;

  useEffect(() => {
    if (!bridge) return;
    return bridge.onProgress((p) => setProgress(p.message));
  }, [bridge]);

  const discard = (token?: string): void => {
    if (token && bridge) void bridge.discard(token);
  };

  const close = (): void => {
    if (phase === 'importing') return;
    if (phase !== 'done' && inspected) discard(inspected.token);
    onClose();
  };

  const pick = async (): Promise<void> => {
    if (!bridge) {
      setError('音色分享需要在桌面应用中使用');
      return;
    }
    const picked = await bridge.pickPackage();
    if (!picked.picked || !picked.path) return;
    setPhase('inspecting');
    setError('');
    setFailedChecks([]);
    setProgress('正在检查分享包…');
    const res = await bridge.inspect(picked.path);
    if (!res.ok || !res.token || !res.report || !res.preview) {
      setPhase('pick');
      setError(res.error || '分享包未通过校验');
      setFailedChecks(res.report ?? []);
      return;
    }
    setInspected({
      token: res.token,
      report: res.report,
      preview: res.preview,
      duplicate: res.duplicate ?? null,
    });
    setDupAction('new');
    setPhase('report');
  };

  const runImport = async (): Promise<void> => {
    if (!bridge || !inspected) return;
    setPhase('importing');
    setError('');
    setProgress('正在写入音色…');
    const res = await bridge.import({
      token: inspected.token,
      skipCheck,
      duplicateAction: dupAction,
      replaceId: dupAction === 'replace' ? inspected.duplicate?.id : undefined,
    });
    if (!res.ok || !res.voice) {
      setPhase('report');
      setError(res.message || '导入失败');
      return;
    }
    setResult(res.voice);
    setPhase('done');
    await refreshVoices();
    selectVoice(res.voice.id);
  };

  const statusIcon = (status: CheckItem['status']) => {
    if (status === 'pass') return <CheckCircle2 size={16} />;
    if (status === 'warn') return <AlertTriangle size={16} />;
    return <X size={16} />;
  };

  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={close} onClick={close}>
      <div
        className="tone-modal voice-share-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导入音色分享包"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><ShieldCheck size={18} /></span>
          <b>导入音色分享包</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={close} disabled={phase === 'importing'}>
            <X size={18} />
          </button>
        </div>

        <div className="voice-share-body">
          {phase === 'pick' && (
            <>
              <p className="voice-share-intro">
                选择一个 <code>.cvvoice</code> 文件。导入前会检查包结构、文件校验值、
                音频内容与台词，并用它试合成一句话，确认确实是一个可用的音色。
              </p>
              <button className="cs-tonal voice-share-picker" onClick={() => void pick()}>
                <Upload size={18} />选择音色分享包
              </button>
              {error && (
                <div className="voice-share-error" role="alert">
                  <AlertTriangle size={16} />
                  <span>{error}</span>
                </div>
              )}
              {failedChecks.length > 0 && (
                <div className="voice-share-checks">
                  {failedChecks.map((c) => (
                    <div className={`vs-check ${c.status}`} key={c.id}>
                      {statusIcon(c.status)}
                      <div><b>{c.label}</b><span>{c.detail}</span></div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {(phase === 'inspecting' || phase === 'importing') && (
            <div className="voice-share-busy" role="status">
              <Loader2 size={22} className="spin" />
              <b>{progress || '处理中…'}</b>
              <span>
                {phase === 'importing' && !skipCheck
                  ? '试合成需要模型参与，首次可能较慢，请耐心等待。'
                  : '检查在本地完成，不会修改原文件。'}
              </span>
            </div>
          )}

          {phase === 'report' && inspected && (
            <>
              <div className="voice-share-preview">
                <span className="voice-share-file"><FileArchive size={18} /></span>
                <div className="voice-share-meta">
                  <b>{inspected.preview.name}</b>
                  <span>
                    {inspected.preview.tags.join(' · ') || '无标签'} · {inspected.preview.durationS.toFixed(1)} 秒
                    {inspected.preview.author ? ` · 来自 ${inspected.preview.author}` : ''}
                  </span>
                  <em title={inspected.preview.transcript}>{inspected.preview.transcript}</em>
                </div>
              </div>

              <div className="voice-share-checks">
                {inspected.report.map((c) => (
                  <div className={`vs-check ${c.status}`} key={c.id}>
                    {statusIcon(c.status)}
                    <div><b>{c.label}</b><span>{c.detail}</span></div>
                  </div>
                ))}
              </div>

              {inspected.duplicate && (
                <div className="voice-share-block">
                  <b className="voice-share-label">本机已有相同样本</b>
                  <div className="voice-share-options" role="radiogroup" aria-label="重复音色处理方式">
                    <button
                      role="radio" aria-checked={dupAction === 'new'}
                      className={`vs-opt ${dupAction === 'new' ? 'on' : ''}`}
                      onClick={() => setDupAction('new')}
                    >
                      保留原音色，另存一份
                    </button>
                    <button
                      role="radio" aria-checked={dupAction === 'replace'}
                      className={`vs-opt ${dupAction === 'replace' ? 'on' : ''}`}
                      onClick={() => setDupAction('replace')}
                    >
                      替换「{inspected.duplicate.name}」
                    </button>
                  </div>
                </div>
              )}

              <label className={`voice-share-skip ${skipCheck ? 'on' : ''}`}>
                <input type="checkbox" checked={skipCheck} onChange={(e) => setSkipCheck(e.target.checked)} />
                <span>
                  <b>跳过试合成校验（不推荐）</b>
                  <em>跳过只能确认文件结构正确，无法确认这个音色真的能合成。</em>
                </span>
              </label>

              {error && (
                <div className="voice-share-error" role="alert">
                  <AlertTriangle size={16} />
                  <span>{error}</span>
                </div>
              )}

              <div className="voice-share-foot">
                <button className="cs-ghost" onClick={close}>取消</button>
                <button className="cs-primary" onClick={() => void runImport()}>
                  <Upload size={16} />导入这个音色
                </button>
              </div>
            </>
          )}

          {phase === 'done' && result && (
            <div className="voice-share-done" role="status">
              <CheckCircle2 size={28} />
              <b>已导入「{result.name}」</b>
              <span>它已出现在「我的音色」中，并已设为当前音色。</span>
              <button className="cs-primary" onClick={onClose}>完成</button>
            </div>
          )}
        </div>
      </div>
    </ModalMask>
  );
}
