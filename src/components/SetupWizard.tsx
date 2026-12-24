import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, Gauge, HardDrive, Pause, Play, TriangleAlert, X, Cpu } from 'lucide-react';
import type { DlProgress, DlJob, ModelVariant } from '../types';
import { confirmDownload } from '../downloadSession';
import { ModalMask } from './ModalMask';

const GB = 1024 ** 3;

function fmtGb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

function fmtSpeed(bps: number): string {
  if (!bps || bps < 1024) return '—';
  if (bps < 1024 ** 2) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
}

function fmtEta(sec: number): string {
  if (!sec || !isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m >= 60) return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

/**
 * First-run setup: since 0.3.62 the installer ships neither an env nor weights,
 * so a new machine has to pull a CPU/GPU inference env (backend cannot even
 * boot model-less without it) and then the model. This dialog owns that job —
 * pick a size, watch the bar, restart the backend — and can be dismissed, in
 * which case the app simply stays in model-less mode.
 */
export function SetupWizard() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'intro' | 'down' | 'gpu' | 'done'>('intro');
  const [plan, setPlan] = useState<{ lite: number; full: number; ov?: number; files: number } | null>(null);
  const [variant, setVariant] = useState<ModelVariant>('lite');
  const [gpu, setGpu] = useState<{ name: string; cuda: boolean; vramMb: number } | null>(null);
  const [free, setFree] = useState(0);
  const [wantGpu, setWantGpu] = useState(false);
  const [prog, setProg] = useState<DlProgress | null>(null);
  const [paused, setPaused] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState('');
  const [gpuNote, setGpuNote] = useState('');
  const [doneNote, setDoneNote] = useState('');
  // null = still probing; false = no env anywhere (fresh 0.3.62+ install),
  // true = an env (downloaded, imported or legacy-bundled) already works
  const [envAny, setEnvAny] = useState<boolean | null>(null);
  const startedRef = useRef(false);
  // the job the progress bar is currently on — the resume button and the
  // "which step comes last" check both need it without re-rendering
  const curJobRef = useRef<DlJob>('models');
  const lastJobRef = useRef<string>('models');
  const deferredRef = useRef<{ promise: Promise<'resume' | 'cancel'>; resolve: (a: 'resume' | 'cancel') => void } | null>(null);

  const loadEnvAny = () => {
    void window.studio?.backend.status().then((s) => {
      setEnvAny(!!(s.gpuInstalled || s.cpuInstalled));
    });
  };

  // Decide visibility once: only machines without weights get the wizard.
  useEffect(() => {
    const bridge = window.studio;
    if (!bridge?.dl) return;
    void bridge.dl.status().then((s) => {
      if (s.plan) setPlan(s.plan);
      if (s.modelInstalled) return;
      setOpen(true);
      void bridge.dl.plan().then((p) => {
        if (p.ok && p.lite && p.full) setPlan({ lite: p.lite, full: p.full, ov: p.ov, files: p.files || 0 });
      });
      void bridge.gpu().then((g) => {
        setGpu(g);
        if (g.cuda) setWantGpu(true);
        // no discrete card: the OpenVINO drop is half the size and just as fast
        else setVariant('ov');
      });
      void bridge.disk().then((d) => d.ok && setFree(d.free));
      loadEnvAny();
    });
    bridge.dl.onProgress((p) => {
      setProg(p);
      // begin() drives the steps while it is running; this only has to handle
      // background completions, and only when the *final* job lands
      if (p.phase === 'done' && p.job === lastJobRef.current) setStep('done');
    });
    // the settings page offers a "在线下载" entry so a dismissed wizard is not
    // the end of the road for a machine that still has no weights
    const reopen = () => {
      startedRef.current = false;
      setStep('intro');
      setError('');
      setOpen(true);
      void bridge.dl.plan().then((p) => {
        if (p.ok && p.lite && p.full) setPlan({ lite: p.lite, full: p.full, ov: p.ov, files: p.files || 0 });
      });
      void bridge.gpu().then((g) => { setGpu(g); if (g.cuda) setWantGpu(true); else setVariant('ov'); });
      void bridge.disk().then((d) => d.ok && setFree(d.free));
      loadEnvAny();
    };
    window.addEventListener('cosy:setup', reopen);
    return () => window.removeEventListener('cosy:setup', reopen);
  }, []);

  const needBytes = useMemo(() => {
    if (!plan) return 0;
    const model = variant === 'full' ? plan.full : variant === 'ov' ? (plan.ov || 0) : plan.lite;
    // no env anywhere yet: the archive comes down before the weights
    const env = envAny === false ? (wantGpu && gpu?.cuda ? 2.5 * GB : 0.25 * GB) : 0;
    // env already present (legacy install): the GPU pack is a post-model add-on
    const gpuPack = envAny === true && wantGpu && gpu?.cuda ? 2.5 * GB : 0;
    return model + env + gpuPack;
  }, [plan, variant, wantGpu, gpu, envAny]);

  const enough = free === 0 || free > needBytes * 1.1;

  const resetAfterCancel = () => {
    startedRef.current = false;
    deferredRef.current = null;
    setPaused(false);
    setCancelling(false);
    setProg(null);
    setError('');
    setStep('intro');
  };

  const runJob = async (job: DlJob, opts?: { variant?: ModelVariant }) => {
    const bridge = window.studio;
    if (!bridge?.dl) return { ok: false, message: '下载不可用' };
    curJobRef.current = job;
    for (;;) {
      let resolve!: (a: 'resume' | 'cancel') => void;
      const promise = new Promise<'resume' | 'cancel'>((r) => { resolve = r; });
      deferredRef.current = { promise, resolve };
      const r = job === 'models'
        ? await bridge.dl.start(job, opts?.variant)
        : await bridge.dl.start(job);
      if (r.ok || r.message !== '已暂停') {
        deferredRef.current = null;
        return r;
      }
      const action = await promise;
      deferredRef.current = null;
      if (action === 'resume') {
        setPaused(false);
        continue;
      }
      setCancelling(true);
      await bridge.dl.cancel();
      setCancelling(false);
      return { ok: false, message: '已取消' };
    }
  };

  const togglePause = () => {
    if (paused) {
      setPaused(false);
      deferredRef.current?.resolve('resume');
      return;
    }
    setPaused(true);
    void window.studio?.dl.pause();
  };

  const cancelRun = async () => {
    const bridge = window.studio;
    if (!bridge?.dl) return;
    if (paused) {
      setPaused(false);
      deferredRef.current?.resolve('cancel');
      return;
    }
    setCancelling(true);
    await bridge.dl.cancel();
  };

  const begin = async () => {
    const bridge = window.studio;
    if (!bridge?.dl || startedRef.current) return;
    const parts: string[] = [];
    if (envAny === false) parts.push(wantGpu && gpu?.cuda ? 'GPU 推理环境包' : 'CPU 环境包');
    parts.push(variant === 'ov' ? 'OpenVINO 模型' : variant === 'full' ? '完整版模型' : '精简版模型');
    if (wantGpu && gpu?.cuda && variant !== 'ov' && envAny === true) parts.push('GPU 加速包');
    const ok = await confirmDownload({
      title: '开始首次下载',
      message: `将从 ModelScope 下载 ${parts.join('、')}。下载过程中可暂停或取消，取消会自动删除临时文件。确定开始吗？`,
    });
    if (!ok || startedRef.current) return;
    startedRef.current = true;
    setError('');
    setCancelling(false);
    setPaused(false);
    setStep('down');

    // A fresh 0.3.62+ install has no env at all — the backend cannot even boot
    // model-less, so the env archive comes down before the weights.
    if (envAny === false) {
      const envJob: DlJob = wantGpu && gpu?.cuda ? 'env-gpu' : 'env-cpu';
      const e = await runJob(envJob);
      if (!e.ok) {
        if (e.message === '已取消') { resetAfterCancel(); return; }
        setError(e.message || '环境包下载失败');
        setStep('intro');
        startedRef.current = false;
        return;
      }
    }

    const modelJob: DlJob = variant === 'ov' ? 'ov' : 'models';
    const r = modelJob === 'ov'
      ? await runJob('ov')
      : await runJob('models', { variant });
    if (!r.ok) {
      if (r.message === '已取消') { resetAfterCancel(); return; }
      setError(r.message || '下载失败');
      setStep('intro');
      startedRef.current = false;
      return;
    }
    if (wantGpu && gpu?.cuda && variant !== 'ov' && envAny === true) {
      // an env already existed (legacy install): GPU pack stays the add-on it was
      setStep('gpu');
      const g = await runJob('env-gpu');
      if (!g.ok) setGpuNote(g.message === '已取消' ? 'GPU 加速包已取消，将使用 CPU 运行' : (g.message || 'GPU 加速包安装失败，将使用 CPU 运行'));
    }
    lastJobRef.current = curJobRef.current;
    setStep('done');
    setDoneNote('');
    // main restarts the backend itself once the weights land (it has to: the
    // running python was started in model-less mode). Just re-read the state.
    void bridge.dl.status();
  };

  if (!open) return null;

  const pct = Math.max(0, Math.min(100, prog?.percent || 0));

  return (
    <ModalMask
      className="ovl-mask setup-ovl"
      role="dialog"
      aria-modal="true"
      aria-label="首次启动准备"
      onClose={() => setOpen(false)}
    >
      <div className="setup-card">
        <button className="setup-close" onClick={() => setOpen(false)} aria-label="稍后再说" title="稍后再说">
          <X size={18} />
        </button>

        {step === 'intro' && (
          <>
            <div className="setup-head">
              <span className="setup-badge">首次启动</span>
              <h2>先准备推理环境</h2>
              <p>
                {envAny === false
                  ? '安装包不再内置运行环境：推理环境与模型权重都从 ModelScope 下载一次。下载支持断点续传，中断后重开会接着下。'
                  : '安装包只带运行环境，模型权重（约 2.7–9 GB）需要从 ModelScope 下载一次。下载支持断点续传，中断后重开会接着下。'}
              </p>
            </div>

            <div className="setup-block">
              <span className="setup-label">模型档位</span>
              <div className="setup-opts">
                <button
                  className={`setup-opt ${variant === 'ov' ? 'on' : ''}`}
                  onClick={() => setVariant('ov')}
                >
                  <span className="setup-opt-top">
                    <b>OpenVINO</b>
                    {plan?.ov ? <em>{fmtGb(plan.ov)}</em> : null}
                  </span>
                  <span className="setup-opt-desc">体积最小，走 OpenVINO 引擎；没有 NVIDIA 显卡时推荐。个别句子语速可能偏慢。</span>
                </button>
                <button
                  className={`setup-opt ${variant === 'lite' ? 'on' : ''}`}
                  onClick={() => setVariant('lite')}
                >
                  <span className="setup-opt-top">
                    <b>精简</b>
                    {plan && <em>{fmtGb(plan.lite)}</em>}
                  </span>
                  <span className="setup-opt-desc">推理必需的全部权重，含默认 llm.rl.pt。推荐。</span>
                </button>
                <button
                  className={`setup-opt ${variant === 'full' ? 'on' : ''}`}
                  onClick={() => setVariant('full')}
                >
                  <span className="setup-opt-top">
                    <b>完整</b>
                    {plan && <em>{fmtGb(plan.full)}</em>}
                  </span>
                  <span className="setup-opt-desc">额外带上基础 llm.pt、批处理与 ONNX 导出文件，可在设置页切换模型。</span>
                </button>
              </div>
            </div>

            <div className="setup-block">
              <span className="setup-label">本机环境</span>
              <div className="setup-rows">
                <div className="setup-row">
                  <Cpu size={16} />
                  <span className="setup-row-k">显卡</span>
                  <span className="setup-row-v">
                    {gpu?.name || '未检测到'}
                    {gpu?.cuda ? ' · 支持 CUDA' : ' · 仅 CPU 运行'}
                  </span>
                </div>
                <div className="setup-row">
                  <Cpu size={16} />
                  <span className="setup-row-k">推理环境</span>
                  <span className="setup-row-v">
                    {envAny === null
                      ? '检测中…'
                      : envAny
                        ? '已就绪，无需下载'
                        : wantGpu && gpu?.cuda
                          ? '待下载 GPU 加速包（约 2.3 GB）'
                          : '待下载 CPU 环境包（约 210 MB）'}
                  </span>
                </div>
                <div className="setup-row">
                  <HardDrive size={16} />
                  <span className="setup-row-k">剩余空间</span>
                  <span className={`setup-row-v ${enough ? '' : 'bad'}`}>
                    {free ? fmtGb(free) : '—'}
                    {needBytes > 0 && ` / 需要约 ${fmtGb(needBytes)}`}
                  </span>
                </div>
                <div className="setup-row">
                  <Gauge size={16} />
                  <span className="setup-row-k">推理速度</span>
                  <span className="setup-row-v">
                    {gpu?.cuda ? 'GPU 环境约 0.5–1× 实时' : variant === 'ov' ? 'CPU 约 2–3× 实时（OpenVINO）' : 'CPU 约 3–4× 实时（较慢）'}
                  </span>
                </div>
              </div>
            </div>

            {gpu?.cuda && (
              <label className="setup-check">
                <input type="checkbox" checked={wantGpu} onChange={(e) => setWantGpu(e.target.checked)} />
                {envAny === false ? (
                  <span>
                    使用 <b>GPU 加速包</b>作为推理环境（约 2.3 GB，含 CUDA 加速与完整 OpenVINO）
                    <em>不选则下载 CPU 环境包（约 210 MB），合成会慢 5–10 倍</em>
                  </span>
                ) : (
                  <span>
                    同时下载 <b>GPU 加速包</b>（约 2.3 GB，解压后 7.7 GB）
                    <em>不下载也能用，只是合成会慢 5–10 倍</em>
                  </span>
                )}
              </label>
            )}

            {!enough && (
              <p className="setup-warn">
                <TriangleAlert size={15} /> 磁盘空间可能不足，建议先清理，或改用精简档位。
              </p>
            )}

            <div className="setup-foot">
              <button className="btn-ghost" onClick={() => setOpen(false)}>稍后再说</button>
              <button className="btn-primary" onClick={() => void begin()} disabled={!enough}>
                <Download size={16} /> 开始下载
              </button>
            </div>
          </>
        )}

        {(step === 'down' || step === 'gpu') && (
          <>
            <div className="setup-head">
              <span className="setup-badge">
                {step === 'gpu' ? 'GPU 加速包'
                  : prog?.job === 'env-cpu' || prog?.job === 'env-gpu' ? '推理环境'
                  : '下载模型'}
              </span>
              <h2>{cancelling ? '正在取消…' : paused ? '已暂停' : step === 'gpu' ? '正在安装 GPU 环境' : prog?.job === 'env-cpu' || prog?.job === 'env-gpu' ? '正在下载推理环境' : '正在下载'}</h2>
              <p>
                {prog?.message ||
                  (prog?.phase === 'listing' ? '正在获取文件清单…' : '正在传输…')}
              </p>
            </div>

            <div className="setup-bar-wrap">
              <div className="setup-bar">
                <i style={{ width: `${pct}%` }} />
              </div>
              <div className="setup-bar-meta">
                <b>{pct.toFixed(1)}%</b>
                <span>
                  {prog ? `${fmtGb(prog.doneBytes)} / ${fmtGb(prog.totalBytes)}` : ''}
                </span>
                <span>{fmtSpeed(prog?.speed || 0)}</span>
                <span>剩余 {fmtEta(prog?.etaSec || 0)}</span>
              </div>
              <div className="setup-bar-file">
                {prog?.fileCount ? `(${prog.fileIndex}/${prog.fileCount}) ` : ''}
                {prog?.file || ''}
              </div>
            </div>

            <div className="setup-foot">
              <button className="btn-ghost" onClick={() => setOpen(false)}>后台继续</button>
              {paused ? (
                <>
                  <button
                    className="btn-ghost"
                    onClick={() => void cancelRun()}
                  >
                    <X size={16} /> 取消下载
                  </button>
                  <button
                    className="btn-primary"
                    onClick={togglePause}
                  >
                    <Play size={16} /> 继续
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="btn-ghost"
                    disabled={cancelling}
                    onClick={() => void cancelRun()}
                  >
                    <X size={16} /> 取消下载
                  </button>
                  <button
                    className="btn-ghost"
                    disabled={cancelling}
                    onClick={togglePause}
                  >
                    <Pause size={16} /> 暂停
                  </button>
                </>
              )}
            </div>
            {error && <p className="setup-warn"><TriangleAlert size={15} /> {error}</p>}
          </>
        )}

        {step === 'done' && (
          <>
            <div className="setup-head">
              <span className="setup-badge ok">完成</span>
              <h2>可以开始用了</h2>
              <p>模型已就位，推理服务正在加载权重，第一次加载需要十几秒。</p>
            </div>
            <div className="setup-rows">
              <div className="setup-row">
                <Check size={16} />
                <span className="setup-row-k">推理环境</span>
                <span className="setup-row-v">
                  {envAny === false
                    ? (wantGpu && gpu?.cuda ? 'GPU 加速包已安装' : 'CPU 环境包已安装')
                    : '已就绪'}
                </span>
              </div>
              <div className="setup-row">
                <Check size={16} />
                <span className="setup-row-k">模型</span>
                <span className="setup-row-v">{variant === 'full' ? '完整版已安装' : variant === 'ov' ? 'OpenVINO 模型已安装' : '精简版已安装'}</span>
              </div>
              {gpu?.cuda && envAny === true && (
                <div className="setup-row">
                  <Check size={16} />
                  <span className="setup-row-k">GPU 环境</span>
                  <span className="setup-row-v">{gpuNote || (wantGpu ? '已安装' : '未安装，使用 CPU')}</span>
                </div>
              )}
            </div>
            {doneNote && <p className="setup-warn"><TriangleAlert size={15} /> {doneNote}</p>}
            <div className="setup-foot">
              <button className="btn-primary" onClick={() => setOpen(false)}>进入应用</button>
            </div>
          </>
        )}
      </div>
    </ModalMask>
  );
}
