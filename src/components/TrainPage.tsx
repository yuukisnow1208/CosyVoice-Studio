import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  AlertTriangle, AudioWaveform, BrainCircuit, CheckCircle2, FlaskConical, Loader2, Mic,
  Play, RotateCcw, X,
} from 'lucide-react';
import * as api from '../api';
import type { LocalEngineInfo } from '../types';
import { useStudio } from '../store';
import { providerName, providerVariantLabel } from '../providers';
import { PillTabs } from './PillTabs';
import { Switch } from './Switch';

const ENGINE_TABS = [
  { id: 'cosyvoice' as const, title: 'CosyVoice3', icon: AudioWaveform },
  { id: 'gsv5' as const, title: 'GPT-SoVITS V5', icon: Mic },
  { id: 'voxcpm' as const, title: 'VoxCPM2', icon: BrainCircuit },
  { id: 'index25' as const, title: 'IndexTTS-2.5', icon: FlaskConical },
];

const ENGINE_NAME: Record<string, string> = {
  cosyvoice: 'CosyVoice3',
  gsv5: 'GPT-SoVITS V5',
  voxcpm: 'VoxCPM2',
  index25: 'IndexTTS-2.5',
};

const STATE_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '训练中',
  done: '已完成',
  error: '失败',
  cancelled: '已取消',
  dry_run: '计划已生成',
};

const STEP_LABEL: Record<string, string> = {
  pending: '等待',
  running: '进行中',
  done: '完成',
  error: '失败',
  cancelled: '已取消',
  dry_run: '已规划',
};

const STAGE_LABEL: Record<string, string> = {
  load_config: '加载配置',
  load_model: '加载模型',
  load_data: '加载数据',
  train: '训练中',
  done: '完成',
};

function pickPath(kind: 'dir' | 'file', title: string, start?: string): Promise<string | null> {
  const b = typeof window !== 'undefined' ? window.studio?.engines : undefined;
  if (!b) return Promise.resolve(null);
  return b.pickPath(kind, title, start).then((r) => (r.picked && r.path ? r.path : null));
}

function baseName(p: string): string {
  if (!p) return '';
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

function isRunning(job: api.TrainJob | null): boolean {
  return !!job && (job.state === 'queued' || job.state === 'running');
}

function useTrainJob(engine: api.TrainingEngineId) {
  const [job, setJob] = useState<api.TrainJob | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setJob(null);
    setLoading(true);
    void api.trainingLatest(engine)
      .then((j) => {
        if (!alive) return;
        setJob(j);
        if (j?.state === 'done' && engine !== 'index25') void useStudio.getState().refreshTrainingAssets(engine);
      })
      .catch(() => { /* backend offline */ })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [engine]);

  const running = isRunning(job);
  const jobId = job?.id;

  useEffect(() => {
    if (!running || !jobId) return;
    let alive = true;
    const t = setInterval(() => {
      void api.trainingGet(jobId)
        .then((j) => {
          if (!alive) return;
          setJob(j);
          if (j?.state === 'done' && engine !== 'index25') void useStudio.getState().refreshTrainingAssets(engine);
        })
        .catch(() => { /* keep the last known state */ });
    }, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [running, jobId, engine]);

  return { job, setJob, loading };
}

function JobPanel({
  job,
  busy,
  onCancel,
  children,
}: {
  job: api.TrainJob | null;
  busy: boolean;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const running = isRunning(job);
  const pct = typeof job?.progress === 'number' ? Math.max(0, Math.min(100, Math.round(job.progress))) : 0;
  const dataset = job?.dataset;
  const hasDataset = !!dataset && (
    typeof dataset.valid_lines === 'number'
    || (typeof dataset.invalid_lines === 'number' && dataset.invalid_lines > 0)
    || (typeof dataset.missing_audio_lines === 'number' && dataset.missing_audio_lines > 0)
    || (Array.isArray(dataset.duplicate_names) && dataset.duplicate_names.length > 0)
  );

  return (
    <section className="train-card train-job-card">
      <div className="train-card-head">
        <b>训练任务</b>
        {job && (
          <span className={`train-state ${job.state}`}>
            {job.state === 'done' && <CheckCircle2 size={13} />}
            {STATE_LABEL[job.state] || job.state}
          </span>
        )}
      </div>
      <div className="train-card-scroll">
        {!job ? (
          <div className="train-empty">
            <AudioWaveform size={22} />
            <span>还没有训练任务</span>
          </div>
        ) : (
          <>
            <div className="train-job-top">
              <div className="train-job-id">
                <b>{job.exp_name || job.id}</b>
                <span>
                  {job.dry_run ? '计划任务' : '训练任务'}
                  {' · '}
                  <code>{job.id}</code>
                </span>
              </div>
              {running && (
                <button className="cs-ghost sm" disabled={busy} onClick={onCancel}>
                  {busy ? <Loader2 size={15} className="spin" /> : <X size={15} />}
                  停止训练
                </button>
              )}
            </div>

            {running && (
              <>
                <div className="st-progress train-progress"><div style={{ width: `${pct}%` }} /></div>
                <div className="train-progress-row">
                  <span>{job.stage ? (STAGE_LABEL[job.stage] || job.stage) : ''}</span>
                  <b>{pct}%</b>
                </div>
              </>
            )}

            {(job.steps?.length || hasDataset || job.paths?.exp_dir) && (
              <div className="train-block">
                {job.steps && job.steps.length > 0 && (
                  <div className="ext-steps">
                    {job.steps.map((s) => (
                      <div key={s.id} className={`ext-step ${s.state}`}>
                        <span className="ext-step-dot" />
                        <span>{s.label}</span>
                        <em>{STEP_LABEL[s.state] || s.state}</em>
                      </div>
                    ))}
                  </div>
                )}
                {hasDataset && (
                  <div className="train-meta">
                    {typeof dataset!.valid_lines === 'number' && (
                      <span>可用样本 <b>{dataset!.valid_lines}</b></span>
                    )}
                    {typeof dataset!.invalid_lines === 'number' && dataset!.invalid_lines > 0 && (
                      <span>无效行 <b>{dataset!.invalid_lines}</b></span>
                    )}
                    {typeof dataset!.missing_audio_lines === 'number' && dataset!.missing_audio_lines > 0 && (
                      <span>缺失音频 <b>{dataset!.missing_audio_lines}</b></span>
                    )}
                    {Array.isArray(dataset!.duplicate_names) && dataset!.duplicate_names.length > 0 && (
                      <span>重名 <b>{dataset!.duplicate_names.length}</b></span>
                    )}
                  </div>
                )}
                {job.paths?.exp_dir && (
                  <div className="train-kv">
                    <span>输出目录</span>
                    <code title={job.paths.exp_dir}>{job.paths.exp_dir}</code>
                  </div>
                )}
              </div>
            )}

            {job.error && <div className="train-note err">{job.error}</div>}
            {children}
          </>
        )}

        {job?.plan && job.plan.length > 0 && (
          <details className="train-plan">
            <summary>
              <span>训练计划</span>
              <em>{job.plan.length}</em>
            </summary>
            {job.plan.map((p) => (
              <div key={p.id} className="train-plan-step">
                <div className="train-plan-head">
                  <b>{p.label}</b>
                  {p.env.length > 0 && <span>{p.env.join(' ')}</span>}
                </div>
                {p.cmd.length > 0 && <code>{p.cmd.join(' ')}</code>}
              </div>
            ))}
          </details>
        )}

        {job?.log && <pre className="ext-log train-log">{job.log}</pre>}
      </div>
    </section>
  );
}

function EngineWarning({ show }: { show: boolean }) {
  if (!show) return null;
  return <div className="train-note warn">尚未安装完整，请先在「设置 → 下载管理」安装模型与运行环境。</div>;
}

function TrainActions({
  busy,
  canRun,
  installedOk,
  confirming,
  onPlan,
  onStart,
  onConfirm,
  onCancelConfirm,
  planBusy,
  startBusy,
}: {
  busy: boolean;
  canRun: boolean;
  installedOk: boolean;
  confirming: boolean;
  onPlan: () => void;
  onStart: () => void;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  planBusy: boolean;
  startBusy: boolean;
}) {
  const disabled = busy || !installedOk || !canRun;
  return (
    <>
      <div className="train-actions">
        <button className="cs-ghost sm" disabled={disabled} onClick={onPlan}>
          {planBusy ? <Loader2 size={15} className="spin" /> : null}
          生成计划
        </button>
        {!confirming ? (
          <button className="cs-tonal sm" disabled={disabled} onClick={() => onStart()}>
            <Play size={15} />
            开始训练
          </button>
        ) : (
          <>
            <button className="cs-tonal sm" disabled={busy} onClick={onConfirm}>
              {startBusy ? <Loader2 size={15} className="spin" /> : <AlertTriangle size={15} />}
              确认开始训练
            </button>
            <button className="cs-ghost sm" disabled={busy} onClick={onCancelConfirm}>取消</button>
          </>
        )}
      </div>
      {confirming && (
        <div className="train-note">训练会先停止已加载的引擎，占用 GPU 并持续较长时间。</div>
      )}
    </>
  );
}

function CosyForm({ info }: { info?: LocalEngineInfo }) {
  const { job, setJob } = useTrainJob('cosyvoice');
  const activateTrainingAsset = useStudio((s) => s.activateTrainingAsset);
  const cosyActive = useStudio((s) => s.trainingAssetActive.cosyvoice);
  const [listPath, setListPath] = useState('');
  const [wavDir, setWavDir] = useState('');
  const [expName, setExpName] = useState('');
  const [targets, setTargets] = useState({ llm: true, flow: true, hifigan: false });
  const [epochsLlm, setEpochsLlm] = useState('5');
  const [epochsFlow, setEpochsFlow] = useState('5');
  const [epochsHifigan, setEpochsHifigan] = useState('2');
  const [lr, setLr] = useState('0.00001');
  const [accum, setAccum] = useState('2');
  const [logInterval, setLogInterval] = useState('10');
  const [useAmp, setUseAmp] = useState(true);
  const [busy, setBusy] = useState<'' | 'plan' | 'start' | 'cancel'>('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [weights, setWeights] = useState<api.CosyWeightsStatus | null>(null);
  const [applyPending, setApplyPending] = useState<string | null>(null);
  const [restorePending, setRestorePending] = useState(false);
  const [applying, setApplying] = useState<'' | 'apply' | 'restore'>('');
  const [applyNotice, setApplyNotice] = useState('');
  const [applyError, setApplyError] = useState('');
  const [restoreNotice, setRestoreNotice] = useState('');
  const [restoreError, setRestoreError] = useState('');

  const ready = info ? info.installed && info.state !== 'missing' && info.state !== 'needs_env' : true;
  const selected = (['llm', 'flow', 'hifigan'] as const).filter((t) => targets[t]);
  const localEngine = useStudio((s) => s.localEngine);
  const modelKey = useStudio((s) => s.trainingAssetModelKey.cosyvoice);
  const cosyKey = modelKey || (weights?.current_llm === 'llm.rl.pt' ? 'llm.rl.pt' : 'llm.pt');
  const onCosy = localEngine === 'cosyvoice';
  const cosyMatch = onCosy && cosyKey === 'llm.pt' && !weights?.fixed;
  const cosyBlockedReason = !onCosy
    ? `当前正在使用 ${providerName(localEngine)}，切换到 CosyVoice3 后才能使用此权重`
    : weights?.fixed
      ? 'OpenVINO 引擎使用转换后的固定权重，不能应用训练权重'
      : cosyKey === 'llm.rl.pt'
        ? '该训练基于 Base 基础版，切换到 Base 基础版后可使用'
        : '';

  const loadWeights = useCallback(() => {
    void api.cosyWeightsStatus().then(setWeights).catch(() => { /* backend offline */ });
  }, []);

  useEffect(() => { loadWeights(); }, [loadWeights, job?.state]);
  useEffect(() => {
    setApplyNotice('');
    setApplyError('');
    setRestoreNotice('');
    setRestoreError('');
    setApplyPending(null);
    setRestorePending(false);
  }, [job?.id]);

  const body = (dryRun: boolean) => ({
    dry_run: dryRun,
    list_path: listPath.trim(),
    wav_dir: wavDir.trim(),
    exp_name: expName.trim(),
    targets: selected,
    epochs_llm: Number(epochsLlm) || 5,
    epochs_flow: Number(epochsFlow) || 5,
    epochs_hifigan: Number(epochsHifigan) || 2,
    lr: Number(lr) || 1e-5,
    accum_grad: Number(accum) || 2,
    log_interval: Number(logInterval) || 10,
    use_amp: useAmp,
  });

  const plan = async () => {
    setBusy('plan'); setError(''); setConfirming(false);
    try { setJob(await api.trainingStart('cosyvoice', body(true))); }
    catch (e) { setError((e as Error).message || '生成计划失败'); }
    finally { setBusy(''); }
  };
  const start = async () => {
    setConfirming(false); setBusy('start'); setError('');
    try { setJob(await api.trainingStart('cosyvoice', body(false))); }
    catch (e) { setError((e as Error).message || '启动训练失败'); }
    finally { setBusy(''); }
  };
  const cancel = async () => {
    if (!job?.id) return;
    setBusy('cancel'); setError('');
    try { setJob(await api.trainingCancel(job.id)); }
    catch (e) { setError((e as Error).message || '取消训练失败'); }
    finally { setBusy(''); }
  };

  const doApply = async () => {
    if (!job) return;
    if (!cosyMatch) {
      setApplyPending(null);
      setApplyError(cosyBlockedReason || '当前模型不能使用该训练权重');
      return;
    }
    setApplying('apply'); setApplyError(''); setApplyNotice(''); setApplyPending(null);
    const ok = await activateTrainingAsset('cosyvoice', job.id);
    if (ok) {
      setApplyNotice('已应用训练权重');
      loadWeights();
    } else {
      setApplyError(useStudio.getState().weightError || '应用训练权重失败');
    }
    setApplying('');
  };
  const doRestore = async () => {
    if (!onCosy) {
      setRestorePending(false);
      setRestoreError(`当前正在使用 ${providerName(localEngine)}，切换到 CosyVoice3 后才能恢复权重`);
      return;
    }
    setRestorePending(false); setApplying('restore'); setRestoreError(''); setRestoreNotice('');
    const ok = await activateTrainingAsset('cosyvoice', null);
    if (ok) {
      setRestoreNotice('已恢复原始权重');
      loadWeights();
    } else {
      setRestoreError(useStudio.getState().weightError || '恢复原始权重失败');
    }
    setApplying('');
  };

  const canRun = !!listPath.trim() && !!wavDir.trim() && !!expName.trim() && selected.length > 0;
  const artifacts: api.TrainArtifact = job?.state === 'done' ? (job.artifacts || {}) : {};
  const hasArtifacts = !!(artifacts.llm || artifacts.flow || artifacts.hifigan);
  const cosyJobActive = !!job && (cosyActive?.kind === 'trained' || cosyActive?.kind === 'partial')
    && cosyActive.asset_id === job.id;
  const cosyActivePartial = cosyActive?.kind === 'partial';
  const hasRestore = !!weights && (
    weights.backups.flow || weights.backups.hifigan
    || weights.trained_llm.length > 0 || weights.current_llm.startsWith('llm.trained-')
  );
  const backupLabel = weights
    ? [weights.backups.flow ? 'Flow' : '', weights.backups.hifigan ? 'HiFi-GAN' : ''].filter(Boolean).join(' / ') || '无'
    : '—';
  const targetMeta: { id: 'llm' | 'flow' | 'hifigan'; label: string; file: string }[] = [
    { id: 'llm', label: 'LLM', file: 'llm' },
    { id: 'flow', label: 'Flow', file: 'flow.pt' },
    { id: 'hifigan', label: 'HiFi-GAN', file: 'hift.pt' },
  ];

  return (
    <>
      <section className="train-card train-form-card">
        <div className="train-card-head">
          <b>训练配置</b>
          <span className="train-card-sub">CosyVoice3</span>
        </div>
        <div className="train-card-scroll">
          <div className="train-fields">
            <label className="ext-field full">
              <span>训练清单</span>
              <div className="ext-pick">
                <input value={listPath} onChange={(e) => setListPath(e.target.value)} placeholder="dataset.list" />
                <button className="cs-ghost sm" onClick={async () => { const p = await pickPath('file', '选择训练清单'); if (p) setListPath(p); }}>选择清单</button>
              </div>
            </label>
            <label className="ext-field full">
              <span>音频目录</span>
              <div className="ext-pick">
                <input value={wavDir} onChange={(e) => setWavDir(e.target.value)} placeholder="音频文件目录" />
                <button className="cs-ghost sm" onClick={async () => { const p = await pickPath('dir', '选择音频目录'); if (p) setWavDir(p); }}>选择目录</button>
              </div>
            </label>
            <label className="ext-field full">
              <span>实验名称</span>
              <input value={expName} onChange={(e) => setExpName(e.target.value)} placeholder="cosy_exp1" />
            </label>

            <div className="ext-field full">
              <span>训练模块</span>
              <div className="train-modules">
                {targetMeta.map((t) => (
                  <div key={t.id} className={`train-module ${targets[t.id] ? 'on' : ''}`}>
                    <b>{t.label}</b>
                    <Switch
                      on={targets[t.id]}
                      label={t.label}
                      onChange={(v) => setTargets((s) => ({ ...s, [t.id]: v }))}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="train-nums">
              <label className="ext-field">
                <span>LLM 轮数</span>
                <input type="number" min={1} max={200} value={epochsLlm} onChange={(e) => setEpochsLlm(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>Flow 轮数</span>
                <input type="number" min={1} max={200} value={epochsFlow} onChange={(e) => setEpochsFlow(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>HiFi-GAN 轮数</span>
                <input type="number" min={1} max={200} value={epochsHifigan} onChange={(e) => setEpochsHifigan(e.target.value)} />
              </label>
            </div>

            <label className="ext-field">
              <span>学习率</span>
              <input type="number" step="0.000001" min={1e-7} max={0.01} value={lr} onChange={(e) => setLr(e.target.value)} />
            </label>
            <label className="ext-field">
              <span>梯度累积</span>
              <input type="number" min={1} max={32} value={accum} onChange={(e) => setAccum(e.target.value)} />
            </label>
            <label className="ext-field">
              <span>日志间隔</span>
              <input type="number" min={1} max={1000} value={logInterval} onChange={(e) => setLogInterval(e.target.value)} />
            </label>
            <div className="ext-field">
              <span>混合精度（BF16）</span>
              <div className="train-inline-switch">
                <Switch on={useAmp} label="混合精度（BF16）" onChange={setUseAmp} />
                <span>BF16</span>
              </div>
            </div>
          </div>

          <div className="train-weights">
            <div className="train-sub">模型权重</div>
            {cosyActive && cosyActive.kind !== 'base' && (
              <div className="train-note ok">
                <span>当前使用：</span>
                <span>
                  {cosyActive.name || (cosyActive.kind === 'custom' ? '自定义权重' : '训练权重')}
                  {cosyActive.kind === 'partial' ? '（部分）' : cosyActive.kind === 'custom' ? '（自定义）' : ''}
                </span>
              </div>
            )}
            <div className="train-kv">
              <span>当前 LLM</span>
              <code title={weights?.current_llm || ''}>{weights?.current_llm || '—'}</code>
            </div>
            <div className="train-note">训练固定使用 Base 基础版（llm.pt）作为底模</div>
            <div className="train-kv">
              <span>Flow / HiFi-GAN 备份</span>
              <b>{backupLabel}</b>
            </div>
            {weights?.fixed && (
              <div className="train-note warn">OpenVINO 引擎使用转换后的固定权重，不能应用训练权重</div>
            )}
            {!restorePending && hasRestore && (
              <div className="train-actions">
                <button
                  className="cs-ghost sm"
                  disabled={!!applying || !!weights?.fixed || !onCosy}
                  onClick={() => setRestorePending(true)}
                >
                  {applying === 'restore' ? <Loader2 size={15} className="spin" /> : <RotateCcw size={15} />}
                  恢复原始权重
                </button>
              </div>
            )}
            {restorePending && (
              <>
                <div className="train-note">将 Flow / HiFi-GAN 替换回备份权重，并把 LLM 切换回默认权重。</div>
                <div className="train-actions">
                  <button className="cs-tonal sm" disabled={!!applying} onClick={() => void doRestore()}>
                    {applying === 'restore' ? <Loader2 size={15} className="spin" /> : null}
                    确认恢复
                  </button>
                  <button className="cs-ghost sm" disabled={!!applying} onClick={() => setRestorePending(false)}>取消</button>
                </div>
              </>
            )}
            {restoreNotice && <div className="train-note ok">{restoreNotice}</div>}
            {restoreError && <div className="train-note err">{restoreError}</div>}
          </div>
        </div>
        <div className="train-card-foot">
          <TrainActions
            busy={!!busy}
            canRun={canRun}
            installedOk={ready}
            confirming={confirming}
            planBusy={busy === 'plan'}
            startBusy={busy === 'start'}
            onPlan={() => void plan()}
            onStart={() => setConfirming(true)}
            onConfirm={() => void start()}
            onCancelConfirm={() => setConfirming(false)}
          />
          <EngineWarning show={!!info && !ready} />
          {error && <div className="train-note err">{error}</div>}
        </div>
      </section>

      <JobPanel job={job} busy={!!busy} onCancel={() => void cancel()}>
        {job?.state === 'done' && hasArtifacts && (
          <div className="train-artifacts">
            <div className="train-sub">训练产物</div>
            {weights?.fixed && (
              <div className="train-note warn">OpenVINO 引擎使用转换后的固定权重，不能应用训练权重</div>
            )}
            {targetMeta.map((t) => {
              const path = artifacts[t.id];
              if (!path) return null;
              return (
                <div className="train-art-row" key={t.id}>
                  <div className="train-art-txt">
                    <b>{t.label}</b>
                    <span title={path}>{baseName(path)}</span>
                  </div>
                </div>
              );
            })}
            {applyPending === 'profile' ? (
              <div className="train-confirm-inline">
                <button className="cs-tonal sm" disabled={!!applying} onClick={() => void doApply()}>
                  {applying === 'apply' ? <Loader2 size={15} className="spin" /> : null}
                  确认应用
                </button>
                <button className="cs-ghost sm" disabled={!!applying} onClick={() => setApplyPending(null)}>取消</button>
              </div>
            ) : cosyJobActive ? (
              <div className="train-art-actions">
                <span className="train-badge active">
                  <CheckCircle2 size={15} />{cosyActivePartial ? '部分使用中' : '使用中'}
                </span>
              </div>
            ) : (
              <div className="train-art-actions">
                <button
                  className="cs-ghost sm"
                  disabled={!!applying || !cosyMatch}
                  onClick={() => setApplyPending('profile')}
                >
                  {applying === 'apply' ? <Loader2 size={15} className="spin" /> : null}
                  使用此权重
                </button>
              </div>
            )}
            {!cosyMatch && cosyBlockedReason && <div className="train-note warn">{cosyBlockedReason}</div>}
            {applyPending === 'profile' && (
              <div className="train-note">将使用该实验的全部训练权重，未包含的模块恢复当前模型的原始权重。</div>
            )}
            {applyNotice && <div className="train-note ok">{applyNotice}</div>}
            {applyError && <div className="train-note err">{applyError}</div>}
          </div>
        )}
      </JobPanel>
    </>
  );
}

function GsvForm({ info }: { info?: LocalEngineInfo }) {
  const { job, setJob } = useTrainJob('gsv5');
  const activateTrainingAsset = useStudio((s) => s.activateTrainingAsset);
  const gsvActive = useStudio((s) => s.trainingAssetActive.gsv5);
  const saving = useStudio((s) => s.localEngineSaving || s.weightSwitching === 'gsv5');
  const [listPath, setListPath] = useState('');
  const [wavDir, setWavDir] = useState('');
  const [expName, setExpName] = useState('');
  const [s1Epochs, setS1Epochs] = useState('8');
  const [s2Epochs, setS2Epochs] = useState('8');
  const [s1Batch, setS1Batch] = useState('4');
  const [s2Batch, setS2Batch] = useState('4');
  const [loraRank, setLoraRank] = useState('32');
  const [busy, setBusy] = useState<'' | 'plan' | 'start' | 'cancel'>('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [applyNotice, setApplyNotice] = useState('');
  const [applyError, setApplyError] = useState('');

  const ready = !!info && info.installed && !info.needs_env && info.state !== 'missing';
  const localEngine = useStudio((s) => s.localEngine);
  const currentVariant = info?.variant || 'v5dev';
  const jobVariant = job?.variant || job?.params?.variant || currentVariant;
  const onGsv = localEngine === 'gsv5';
  const gsvMatch = onGsv && jobVariant === currentVariant;
  const gsvBlockedReason = !onGsv
    ? `当前正在使用 ${providerName(localEngine)}，切换到 GPT-SoVITS V5 后才能使用此权重`
    : jobVariant !== currentVariant
      ? `该训练权重属于 ${providerVariantLabel('gsv5', jobVariant)}，当前为 ${providerVariantLabel('gsv5', currentVariant)}，请切换底模后再使用`
      : '';

  const body = (dryRun: boolean) => ({
    dry_run: dryRun,
    list_path: listPath.trim(),
    wav_dir: wavDir.trim(),
    exp_name: expName.trim(),
    variant: info?.variant || 'v5dev',
    s1_epochs: Number(s1Epochs) || 8,
    s2_epochs: Number(s2Epochs) || 8,
    s1_batch: Number(s1Batch) || 4,
    s2_batch: Number(s2Batch) || 4,
    lora_rank: Number(loraRank) || 32,
  });

  const plan = async () => {
    setBusy('plan'); setError(''); setConfirming(false);
    try { setJob(await api.trainingStart('gsv5', body(true))); }
    catch (e) { setError((e as Error).message || '生成计划失败'); }
    finally { setBusy(''); }
  };
  const start = async () => {
    setConfirming(false); setBusy('start'); setError('');
    try { setJob(await api.trainingStart('gsv5', body(false))); }
    catch (e) { setError((e as Error).message || '启动训练失败'); }
    finally { setBusy(''); }
  };
  const cancel = async () => {
    if (!job?.id) return;
    setBusy('cancel'); setError('');
    try { setJob(await api.trainingCancel(job.id)); }
    catch (e) { setError((e as Error).message || '取消训练失败'); }
    finally { setBusy(''); }
  };
  const applyWeight = async () => {
    if (!job) return;
    if (!gsvMatch) {
      setApplyNotice('');
      setApplyError(gsvBlockedReason || '当前模型不能使用该训练权重');
      return;
    }
    setApplyNotice(''); setApplyError('');
    const ok = await activateTrainingAsset('gsv5', job.id);
    if (ok) setApplyNotice('已应用训练权重');
    else setApplyError(useStudio.getState().weightError || '切换训练权重失败');
  };

  const canRun = !!listPath.trim() && !!wavDir.trim() && !!expName.trim();
  const artifacts: api.TrainArtifact = job?.state === 'done' ? (job.artifacts || {}) : {};
  const gsvJobActive = !!job && gsvActive?.kind === 'trained' && gsvActive.asset_id === job.id;

  return (
    <>
      <section className="train-card train-form-card">
        <div className="train-card-head">
          <b>训练配置</b>
          <span className="train-card-sub">GPT-SoVITS V5</span>
        </div>
        <div className="train-card-scroll">
          <div className="train-fields">
            <label className="ext-field full">
              <span>训练清单</span>
              <div className="ext-pick">
                <input value={listPath} onChange={(e) => setListPath(e.target.value)} placeholder="dataset.list" />
                <button className="cs-ghost sm" onClick={async () => { const p = await pickPath('file', '选择训练清单'); if (p) setListPath(p); }}>选择清单</button>
              </div>
            </label>
            <label className="ext-field full">
              <span>音频目录</span>
              <div className="ext-pick">
                <input value={wavDir} onChange={(e) => setWavDir(e.target.value)} placeholder="音频文件目录" />
                <button className="cs-ghost sm" onClick={async () => { const p = await pickPath('dir', '选择音频目录'); if (p) setWavDir(p); }}>选择目录</button>
              </div>
            </label>
            <label className="ext-field full">
              <span>实验名称</span>
              <input value={expName} onChange={(e) => setExpName(e.target.value)} placeholder="gsv_exp1" />
            </label>
            <div className="train-nums">
              <label className="ext-field">
                <span>GPT 轮数</span>
                <input type="number" min={1} max={100} value={s1Epochs} onChange={(e) => setS1Epochs(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>SoVITS 轮数</span>
                <input type="number" min={1} max={100} value={s2Epochs} onChange={(e) => setS2Epochs(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>LoRA 秩</span>
                <input type="number" min={4} max={256} value={loraRank} onChange={(e) => setLoraRank(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>GPT 批次</span>
                <input type="number" min={1} max={64} value={s1Batch} onChange={(e) => setS1Batch(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>SoVITS 批次</span>
                <input type="number" min={1} max={64} value={s2Batch} onChange={(e) => setS2Batch(e.target.value)} />
              </label>
            </div>
          </div>
        </div>
        <div className="train-card-foot">
          <TrainActions
            busy={!!busy}
            canRun={canRun}
            installedOk={ready}
            confirming={confirming}
            planBusy={busy === 'plan'}
            startBusy={busy === 'start'}
            onPlan={() => void plan()}
            onStart={() => setConfirming(true)}
            onConfirm={() => void start()}
            onCancelConfirm={() => setConfirming(false)}
          />
          <EngineWarning show={!!info && !ready} />
          {error && <div className="train-note err">{error}</div>}
        </div>
      </section>

      <JobPanel job={job} busy={!!busy} onCancel={() => void cancel()}>
        {job?.state === 'done' && (artifacts.gpt || artifacts.sovits) && (
          <div className="train-artifacts">
            <div className="train-sub">训练产物</div>
            {artifacts.gpt && (
              <div className="train-art-row">
                <div className="train-art-txt">
                  <b>GPT 权重</b>
                  <span title={artifacts.gpt}>{baseName(artifacts.gpt)}</span>
                </div>
              </div>
            )}
            {artifacts.sovits && (
              <div className="train-art-row">
                <div className="train-art-txt">
                  <b>SoVITS 权重（含 V5 LoRA）</b>
                  <span title={artifacts.sovits}>{baseName(artifacts.sovits)}</span>
                </div>
              </div>
            )}
            {gsvJobActive ? (
              <div className="train-art-actions">
                <span className="train-badge active"><CheckCircle2 size={15} />使用中</span>
              </div>
            ) : (
              <div className="train-art-actions">
                <button className="cs-ghost sm" disabled={saving || !gsvMatch} onClick={() => void applyWeight()}>
                  {saving ? <Loader2 size={15} className="spin" /> : null}
                  使用此权重
                </button>
              </div>
            )}
            {!gsvMatch && gsvBlockedReason && <div className="train-note warn">{gsvBlockedReason}</div>}
            {applyNotice && <div className="train-note ok">{applyNotice}</div>}
            {applyError && <div className="train-note err">{applyError}</div>}
          </div>
        )}
      </JobPanel>
    </>
  );
}

function VoxForm({ info }: { info?: LocalEngineInfo }) {
  const { job, setJob } = useTrainJob('voxcpm');
  const activateTrainingAsset = useStudio((s) => s.activateTrainingAsset);
  const voxActive = useStudio((s) => s.trainingAssetActive.voxcpm);
  const saving = useStudio((s) => s.localEngineSaving || s.weightSwitching === 'voxcpm');
  const [manifest, setManifest] = useState('');
  const [valManifest, setValManifest] = useState('');
  const [expName, setExpName] = useState('');
  const [maxSteps, setMaxSteps] = useState('1000');
  const [batchSize, setBatchSize] = useState('1');
  const [gradAccum, setGradAccum] = useState('4');
  const [lr, setLr] = useState('0.0001');
  const [loraRank, setLoraRank] = useState('32');
  const [loraAlpha, setLoraAlpha] = useState('32');
  const [saveInterval, setSaveInterval] = useState('50');
  const [logInterval, setLogInterval] = useState('5');
  const [seed, setSeed] = useState('42');
  const [result, setResult] = useState<api.VoxManifestResult | null>(null);
  const [validateError, setValidateError] = useState('');
  const [busy, setBusy] = useState<'' | 'plan' | 'start' | 'cancel' | 'validate'>('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [applyNotice, setApplyNotice] = useState('');
  const [applyError, setApplyError] = useState('');

  const ready = !!info && info.installed && !info.needs_env && info.state !== 'missing';
  const localEngine = useStudio((s) => s.localEngine);
  const onVox = localEngine === 'voxcpm';
  const voxBlockedReason = onVox ? '' : `当前正在使用 ${providerName(localEngine)}，切换到 VoxCPM2 后才能使用此权重`;

  const body = (dryRun: boolean) => ({
    dry_run: dryRun,
    manifest: manifest.trim(),
    val_manifest: valManifest.trim(),
    exp_name: expName.trim(),
    max_steps: Number(maxSteps) || 1000,
    batch_size: Number(batchSize) || 1,
    grad_accum: Number(gradAccum) || 4,
    lr: Number(lr) || 0.0001,
    lora_rank: Number(loraRank) || 32,
    lora_alpha: Number(loraAlpha) || 32,
    save_interval: Number(saveInterval) || 50,
    log_interval: Number(logInterval) || 5,
    seed: Number(seed) || 42,
  });

  const validate = async () => {
    if (!manifest.trim()) return;
    setBusy('validate'); setValidateError(''); setResult(null);
    try { setResult(await api.validateVoxManifest(manifest.trim())); }
    catch (e) { setValidateError((e as Error).message || '校验失败'); }
    finally { setBusy(''); }
  };
  const plan = async () => {
    setBusy('plan'); setError(''); setConfirming(false);
    try { setJob(await api.trainingStart('voxcpm', body(true))); }
    catch (e) { setError((e as Error).message || '生成计划失败'); }
    finally { setBusy(''); }
  };
  const start = async () => {
    setConfirming(false); setBusy('start'); setError('');
    try { setJob(await api.trainingStart('voxcpm', body(false))); }
    catch (e) { setError((e as Error).message || '启动训练失败'); }
    finally { setBusy(''); }
  };
  const cancel = async () => {
    if (!job?.id) return;
    setBusy('cancel'); setError('');
    try { setJob(await api.trainingCancel(job.id)); }
    catch (e) { setError((e as Error).message || '取消训练失败'); }
    finally { setBusy(''); }
  };
  const applyLora = async () => {
    if (!job) return;
    if (!onVox) {
      setApplyNotice('');
      setApplyError(voxBlockedReason || '当前模型不能使用该训练权重');
      return;
    }
    setApplyNotice(''); setApplyError('');
    const ok = await activateTrainingAsset('voxcpm', job.id);
    if (ok) setApplyNotice('已应用训练权重');
    else setApplyError(useStudio.getState().weightError || '切换训练权重失败');
  };

  const canRun = !!manifest.trim() && !!expName.trim();
  const artifacts: api.TrainArtifact = job?.state === 'done' ? (job.artifacts || {}) : {};
  const voxJobActive = !!job && voxActive?.kind === 'trained' && voxActive.asset_id === job.id;

  return (
    <>
      <section className="train-card train-form-card">
        <div className="train-card-head">
          <b>训练配置</b>
          <span className="train-card-sub">VoxCPM2</span>
        </div>
        <div className="train-card-scroll">
          <div className="train-fields">
            <label className="ext-field full">
              <span>训练清单</span>
              <div className="ext-pick">
                <input
                  value={manifest}
                  onChange={(e) => { setManifest(e.target.value); setResult(null); setValidateError(''); }}
                  placeholder="train.jsonl"
                />
                <button className="cs-ghost sm" onClick={async () => { const p = await pickPath('file', '选择训练清单'); if (p) { setManifest(p); setResult(null); setValidateError(''); } }}>选择清单</button>
                <button
                  className="cs-tonal sm"
                  disabled={!!busy || !manifest.trim()}
                  onClick={() => void validate()}
                >
                  {busy === 'validate' ? <Loader2 size={15} className="spin" /> : null}
                  校验
                </button>
              </div>
            </label>
            {result && (
              <div className={`train-note full ${result.ok ? 'ok' : 'err'}`}>
                <span>{'有效'} {result.valid} / {result.total}</span>
                {result.errors.slice(0, 3).map((e) => (
                  <span key={`${e.line}-${e.message}`} className="set-note-line">{`第 ${e.line} 行：${e.message}`}</span>
                ))}
              </div>
            )}
            {validateError && <div className="train-note err full">{validateError}</div>}
            <label className="ext-field full">
              <span>验证清单（可选）</span>
              <div className="ext-pick">
                <input value={valManifest} onChange={(e) => setValManifest(e.target.value)} placeholder="val.jsonl" />
                <button className="cs-ghost sm" onClick={async () => { const p = await pickPath('file', '选择验证清单'); if (p) setValManifest(p); }}>选择清单</button>
              </div>
            </label>
            <label className="ext-field full">
              <span>实验名称</span>
              <input value={expName} onChange={(e) => setExpName(e.target.value)} placeholder="vox_exp1" />
            </label>

            <div className="train-nums">
              <label className="ext-field">
                <span>最大步数</span>
                <input type="number" min={1} max={100000} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>批大小</span>
                <input type="number" min={1} max={32} value={batchSize} onChange={(e) => setBatchSize(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>梯度累积</span>
                <input type="number" min={1} max={64} value={gradAccum} onChange={(e) => setGradAccum(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>学习率</span>
                <input type="number" step="0.00001" min={1e-6} max={0.01} value={lr} onChange={(e) => setLr(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>LoRA 秩</span>
                <input type="number" min={1} max={256} value={loraRank} onChange={(e) => setLoraRank(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>LoRA Alpha</span>
                <input type="number" min={1} max={512} value={loraAlpha} onChange={(e) => setLoraAlpha(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>保存间隔</span>
                <input type="number" min={1} max={100000} value={saveInterval} onChange={(e) => setSaveInterval(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>日志间隔</span>
                <input type="number" min={1} max={1000} value={logInterval} onChange={(e) => setLogInterval(e.target.value)} />
              </label>
              <label className="ext-field">
                <span>随机种子</span>
                <input type="number" min={0} value={seed} onChange={(e) => setSeed(e.target.value)} />
              </label>
            </div>
          </div>
        </div>
        <div className="train-card-foot">
          <TrainActions
            busy={!!busy}
            canRun={canRun}
            installedOk={ready}
            confirming={confirming}
            planBusy={busy === 'plan'}
            startBusy={busy === 'start'}
            onPlan={() => void plan()}
            onStart={() => setConfirming(true)}
            onConfirm={() => void start()}
            onCancelConfirm={() => setConfirming(false)}
          />
          <EngineWarning show={!!info && !ready} />
          {error && <div className="train-note err">{error}</div>}
        </div>
      </section>

      <JobPanel job={job} busy={!!busy} onCancel={() => void cancel()}>
        {job?.state === 'done' && artifacts.lora && (
          <div className="train-artifacts">
            <div className="train-sub">训练产物</div>
            <div className="train-art-row">
              <div className="train-art-txt">
                <b>LoRA 权重</b>
                <span title={artifacts.lora}>{baseName(artifacts.lora)}</span>
              </div>
            </div>
            {voxJobActive ? (
              <div className="train-art-actions">
                <span className="train-badge active"><CheckCircle2 size={15} />使用中</span>
              </div>
            ) : (
              <div className="train-art-actions">
                <button className="cs-ghost sm" disabled={saving || !onVox} onClick={() => void applyLora()}>
                  {saving ? <Loader2 size={15} className="spin" /> : null}
                  使用此权重
                </button>
              </div>
            )}
            {!onVox && voxBlockedReason && <div className="train-note warn">{voxBlockedReason}</div>}
            {applyNotice && <div className="train-note ok">{applyNotice}</div>}
            {applyError && <div className="train-note err">{applyError}</div>}
          </div>
        )}
      </JobPanel>
    </>
  );
}

function IndexPanel() {
  return (
    <section className="train-card train-unavailable">
      <span className="train-unavailable-icon"><FlaskConical size={26} /></span>
      <b>暂不支持本地训练</b>
      <span className="train-unavailable-reason">官方未提供微调脚本，仅支持推理</span>
      <span className="train-note">IndexTTS-2.5 仅提供推理能力，可在「合成」页选择该引擎使用。</span>
    </section>
  );
}

export function TrainPage() {
  const [engine, setEngine] = useState<api.TrainingEngineId>('cosyvoice');
  const localEngines = useStudio((s) => s.localEngines);
  const refreshTrainingAssets = useStudio((s) => s.refreshTrainingAssets);
  const infoFor = (id: string) => localEngines.find((e) => e.id === id);
  const [active, setActive] = useState<api.TrainJob[]>([]);

  useEffect(() => { void refreshTrainingAssets(); }, [refreshTrainingAssets]);

  const refreshActive = useCallback(() => {
    void api.trainingEngines().then((r) => setActive(r.active || [])).catch(() => { /* backend offline */ });
  }, []);

  useEffect(() => {
    refreshActive();
    const t = setInterval(refreshActive, 4000);
    return () => clearInterval(t);
  }, [refreshActive]);

  const activeOther = active.find(
    (a) => a.engine && a.engine !== engine && ENGINE_TABS.some((t) => t.id === a.engine),
  );

  return (
    <div className="train-wrap">
      <div className="train-head">
        <h1 className="cs-h1">模型训练</h1>
        <PillTabs tabs={ENGINE_TABS} active={engine} onChange={setEngine} ariaLabel="训练引擎" />
      </div>

      {activeOther && (
        <div className="train-active-banner">
          <span className="train-active-txt">
            <Loader2 size={15} className="spin" />
            <b>{ENGINE_NAME[activeOther.engine!] || activeOther.engine}</b>
            <span>正在训练</span>
            {activeOther.exp_name && <em>{activeOther.exp_name}</em>}
          </span>
          <button
            className="cs-ghost sm"
            onClick={() => setEngine(activeOther.engine as api.TrainingEngineId)}
          >
            查看
          </button>
        </div>
      )}

      <div className="train-grid">
        {engine === 'cosyvoice' && <CosyForm info={infoFor('cosyvoice')} />}
        {engine === 'gsv5' && <GsvForm info={infoFor('gsv5')} />}
        {engine === 'voxcpm' && <VoxForm info={infoFor('voxcpm')} />}
        {engine === 'index25' && <IndexPanel />}
      </div>
    </div>
  );
}
