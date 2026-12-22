import { useStudio } from './store';

type JobResult = { ok: boolean; message: string };

/** Ask before starting any network download (the app's "second confirmation"). */
export function confirmDownload(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
}): Promise<boolean> {
  return new Promise((resolve) => {
    useStudio.getState().showDialog({
      tone: 'warn',
      title: opts.title,
      message: opts.message,
      confirmLabel: opts.confirmLabel || '开始下载',
      cancelLabel: '取消',
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

/**
 * Runs one online download job and keeps it resumable: a paused job leaves the
 * overlay visible with "继续 / 取消下载"; resuming calls `run` again (the main
 * process skips completed files and continues from `.part`), and cancelling
 * asks main to remove all temporary files for the job.
 */
export async function runResumable(run: () => Promise<JobResult>): Promise<JobResult> {
  for (;;) {
    const r = await run();
    if (r.ok || r.message !== '已暂停') return r;
    const st = useStudio.getState();
    const action = await new Promise<'resume' | 'cancel'>((resolve) => {
      st.patchInstall({
        phase: 'paused',
        paused: true,
        pausing: false,
        canPause: false,
        stage: '已暂停',
        onResume: () => resolve('resume'),
        onCancel: () => resolve('cancel'),
      });
    });
    const cur = useStudio.getState();
    if (action === 'resume') {
      cur.patchInstall({
        phase: 'extract',
        paused: false,
        pausing: false,
        cancelling: false,
        canPause: true,
        stage: '正在恢复下载…',
        onResume: undefined,
        onCancel: undefined,
      });
      continue;
    }
    cur.patchInstall({
      paused: false,
      cancelling: true,
      canPause: false,
      canCancel: false,
      stage: '正在取消，删除临时文件…',
      onResume: undefined,
      onCancel: undefined,
    });
    await window.studio?.dl.cancel();
    return { ok: false, message: '已取消' };
  }
}
