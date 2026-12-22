import { useEffect } from 'react';
import { Check, TriangleAlert, CircleX, AppWindow, Minimize2, Power, Pause, Play, X } from 'lucide-react';
import { useStudio } from '../store';

const R = 46;
const CIRC = 2 * Math.PI * R;

/**
 * Full-screen install indicator. Sits above every page with a blurred backdrop
 * so a long extraction cannot be mistaken for a frozen window.
 */
export function InstallOverlay() {
  const job = useStudio((s) => s.installJob);
  const patchInstall = useStudio((s) => s.patchInstall);
  if (!job || job.minimized) return null;

  const indeterminate = job.phase === 'starting';
  const pct = Math.max(0, Math.min(100, job.percent));
  const dash = indeterminate ? CIRC * 0.28 : (CIRC * pct) / 100;
  const paused = job.phase === 'paused' || !!job.paused;

  return (
    <div className="ovl-mask install-ovl" role="dialog" aria-modal="true" aria-label={job.title}>
      <div className="ovl-card install-card">
        {job.phase !== 'error' && (
          <button
            type="button"
            className="cs-iconbtn install-min"
            aria-label="后台下载"
            title="后台下载"
            onClick={() => patchInstall({ minimized: true })}
          >
            <Minimize2 size={18} />
          </button>
        )}
        <div className="install-ring-wrap">
          <svg className={`install-ring ${indeterminate ? 'spin-ring' : ''}`} viewBox="0 0 112 112" width="112" height="112" aria-hidden="true">
            <circle className="install-ring-bg" cx="56" cy="56" r={R} />
            <circle
              className={`install-ring-fg ${job.phase === 'error' ? 'bad' : ''}`}
              cx="56" cy="56" r={R}
              strokeDasharray={`${dash} ${CIRC - dash}`}
              strokeDashoffset={CIRC * 0.25}
            />
          </svg>
          <span className="install-pct">{indeterminate ? '…' : `${Math.round(pct)}%`}</span>
        </div>

        <b className="install-title">{job.title}</b>
        {job.subtitle && <span className="install-sub">{job.subtitle}</span>}
        <span className={`install-stage ${job.phase === 'error' ? 'bad' : ''}`}>{job.error || job.stage}</span>

        {job.phase === 'starting' && (
          <div className="install-dots" aria-hidden="true"><i /><i /><i /></div>
        )}

        {(job.canPause || job.canCancel || paused) && (
          <div className="install-actions">
            {paused ? (
              <>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!!job.cancelling}
                  onClick={() => job.onResume?.()}
                >
                  <Play size={16} />继续下载
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={!!job.cancelling}
                  onClick={() => {
                    patchInstall({ cancelling: true, paused: false, canPause: false, canCancel: false, stage: '正在取消，删除临时文件…' });
                    job.onCancel?.();
                  }}
                >
                  <X size={16} />取消下载
                </button>
              </>
            ) : (
              <>
                {job.canPause && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={!!job.pausing || !!job.cancelling}
                    onClick={() => {
                      patchInstall({ pausing: true, canPause: false, stage: '正在暂停…' });
                      void window.studio?.dl.pause();
                    }}
                  >
                    <Pause size={16} />暂停
                  </button>
                )}
                {job.canCancel && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={!!job.cancelling}
                    onClick={() => {
                      patchInstall({ cancelling: true, canPause: false, canCancel: false, stage: '正在取消，删除临时文件…' });
                      void window.studio?.dl.cancel();
                    }}
                  >
                    <X size={16} />取消下载
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** One-time prompt shown by the main process the first time the main window
 *  is closed: ask whether closing should hide to tray or quit the app. */
export function ClosePrompt({ onChoose }: { onChoose: (action: 'minimize' | 'quit' | 'cancel') => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onChoose('cancel');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onChoose]);

  return (
    <div className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-labelledby="close-prompt-title">
      <div className="ovl-card dialog-card close-prompt">
        <div className="dialog-mark info" aria-hidden="true">
          <AppWindow size={24} />
        </div>
        <b className="dialog-title" id="close-prompt-title">关闭窗口时</b>
        <p className="dialog-msg">
          要关闭到最小化，还是直接退出软件？{'\n'}选择后会记住，可在「设置 → Studio设置」中修改。
        </p>
        <div className="close-prompt-opts">
          <button type="button" className="close-prompt-opt" autoFocus onClick={() => onChoose('minimize')}>
            <span className="set-mode-icon"><Minimize2 size={20} /></span>
            <span className="set-mode-txt">
              <b>关闭到最小化</b>
              <span>隐藏到系统托盘，推理服务继续在后台运行</span>
            </span>
          </button>
          <button type="button" className="close-prompt-opt" onClick={() => onChoose('quit')}>
            <span className="set-mode-icon"><Power size={20} /></span>
            <span className="set-mode-txt">
              <b>退出软件</b>
              <span>直接退出软件，同时停止推理服务</span>
            </span>
          </button>
        </div>
        <div className="dialog-actions">
          <button type="button" className="cs-text" onClick={() => onChoose('cancel')}>取消</button>
        </div>
      </div>
    </div>
  );
}

/** Blocking confirm / success dialog with the same blurred backdrop. */
export function AppDialogHost() {
  const dialog = useStudio((s) => s.dialog);
  const close = useStudio((s) => s.closeDialog);
  const relaunch = () => {
    close();
    void window.studio?.app?.relaunch();
  };
  if (!dialog) return null;

  const { tone, title, message, confirmLabel, cancelLabel, restart, onConfirm, onCancel } = dialog;

  const dismiss = () => {
    close();
    onCancel?.();
  };

  return (
    <div className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`ovl-card dialog-card ${tone}`}>
        <div className={`dialog-mark ${tone}`} aria-hidden="true">
          {tone === 'ok' ? <Check size={24} strokeWidth={2.6} /> : tone === 'warn' ? <TriangleAlert size={24} /> : <CircleX size={24} />}
        </div>
        <b className="dialog-title">{title}</b>
        <p className="dialog-msg">{message}</p>
        <div className="dialog-actions">
          {cancelLabel && (
            <button className="cs-text" onClick={dismiss}>{cancelLabel}</button>
          )}
          {restart && (
            <button className="cs-primary" onClick={relaunch}>立即重启</button>
          )}
          {confirmLabel && (
            <button
              className="cs-primary"
              onClick={() => { close(); onConfirm?.(); }}
            >
              {confirmLabel}
            </button>
          )}
          {!confirmLabel && !restart && (
            <button className="cs-primary" onClick={dismiss}>知道了</button>
          )}
        </div>
      </div>
    </div>
  );
}
