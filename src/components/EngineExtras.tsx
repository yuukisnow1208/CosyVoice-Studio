import { useEffect, useState } from 'react';
import { Loader2, Play, X, CheckCircle2, AlertTriangle } from 'lucide-react';
import * as api from '../api';
import type { LocalEngineInfo } from '../types';

type ExtrasProps = {
  engineId: string;
  info?: LocalEngineInfo;
  installed: boolean;
  saving: boolean;
  apply: (patch: Record<string, string>) => void;
};

function pick(kind: 'dir' | 'file', title: string, start?: string): Promise<string | null> {
  const b = typeof window !== 'undefined' ? window.studio?.engines : undefined;
  if (!b) return Promise.resolve(null);
  return b.pickPath(kind, title, start).then((r) => (r.picked && r.path ? r.path : null));
}

function baseName(p: string): string {
  if (!p) return '';
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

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

function GsvExtras({ info, installed, saving, apply }: ExtrasProps) {
  const [gpt, setGpt] = useState('');
  const [sovits, setSovits] = useState('');
  const [listPath, setListPath] = useState('');
  const [wavDir, setWavDir] = useState('');
  const [expName, setExpName] = useState('');
  const [s1Epochs, setS1Epochs] = useState('8');
  const [s2Epochs, setS2Epochs] = useState('8');
  const [s1Batch, setS1Batch] = useState('4');
  const [s2Batch, setS2Batch] = useState('4');
  const [loraRank, setLoraRank] = useState('32');
  const [job, setJob] = useState<api.TrainJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setGpt(info?.weights?.gpt || '');
    setSovits(info?.weights?.sovits || '');
  }, [info?.weights?.gpt, info?.weights?.sovits]);

  useEffect(() => {
    let alive = true;
    void api.gsvTrainLatest().then((j) => { if (alive) setJob(j); }).catch(() => { /* backend offline */ });
    return () => { alive = false; };
  }, []);

  const state = job?.state || '';
  const running = state === 'queued' || state === 'running';

  useEffect(() => {
    if (!running || !job?.id) return;
    let alive = true;
    const t = setInterval(() => {
      void api.gsvTrainGet(job.id).then((j) => { if (alive) setJob(j); }).catch(() => { /* keep old state */ });
    }, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [running, job?.id]);

  const body = (dryRun: boolean) => ({
    dry_run: dryRun,
    list_path: listPath,
    wav_dir: wavDir,
    exp_name: expName,
    variant: info?.variant || 'v5dev',
    s1_epochs: Number(s1Epochs) || 8,
    s2_epochs: Number(s2Epochs) || 8,
    s1_batch: Number(s1Batch) || 4,
    s2_batch: Number(s2Batch) || 4,
    lora_rank: Number(loraRank) || 32,
  });

  const runPlan = async () => {
    setBusy(true); setError('');
    try { setJob(await api.gsvTrainStart(body(true))); }
    catch (e) { setError((e as Error).message || '生成计划失败'); }
    finally { setBusy(false); }
  };
  const startTrain = async () => {
    setConfirming(false); setBusy(true); setError('');
    try { setJob(await api.gsvTrainStart(body(false))); }
    catch (e) { setError((e as Error).message || '启动训练失败'); }
    finally { setBusy(false); }
  };
  const cancelTrain = async () => {
    if (!job?.id || !running) return;
    setBusy(true); setError('');
    try { setJob(await api.gsvTrainCancel(job.id)); }
    catch (e) { setError((e as Error).message || '取消训练失败'); }
    finally { setBusy(false); }
  };

  const chooseWeight = async (kind: 'gpt_weights' | 'sovits_weights', title: string) => {
    const p = await pick('file', title, info?.paths?.dir);
    if (!p) return;
    if (kind === 'gpt_weights') setGpt(p); else setSovits(p);
    apply({ [kind]: p });
  };
  const clearWeight = (kind: 'gpt_weights' | 'sovits_weights') => {
    if (kind === 'gpt_weights') setGpt(''); else setSovits('');
    apply({ [kind]: '' });
  };

  const artifactReady = !!job && job.state === 'done' && !!job.artifacts;

  return (
    <>
      <div className="set-choice">
        <div className="set-sub">自定义权重</div>
        <div className="set-row">
          <div className="set-row-txt">
            <b>GPT 权重</b>
            <span title={gpt}>{gpt ? baseName(gpt) : '默认权重'}</span>
          </div>
          <div className="set-row-ctl">
            <button className="cs-ghost sm" disabled={saving} onClick={() => void chooseWeight('gpt_weights', '选择 GPT 权重')}>选择</button>
            {gpt && <button className="cs-ghost sm" disabled={saving} onClick={() => clearWeight('gpt_weights')}>清除</button>}
          </div>
        </div>
        <div className="set-row">
          <div className="set-row-txt">
            <b>SoVITS 权重（含 V5 LoRA）</b>
            <span title={sovits}>{sovits ? baseName(sovits) : '默认权重'}</span>
          </div>
          <div className="set-row-ctl">
            <button className="cs-ghost sm" disabled={saving} onClick={() => void chooseWeight('sovits_weights', '选择 SoVITS / LoRA 权重')}>选择</button>
            {sovits && <button className="cs-ghost sm" disabled={saving} onClick={() => clearWeight('sovits_weights')}>清除</button>}
          </div>
        </div>
      </div>

      <div className="set-choice">
        <div className="set-sub">微调训练</div>
        <div className="ext-grid">
          <label className="ext-field">
            <span>训练清单</span>
            <div className="ext-pick">
              <input value={listPath} onChange={(e) => setListPath(e.target.value)} placeholder="dataset.list" />
              <button className="cs-ghost sm" onClick={async () => { const p = await pick('file', '选择训练清单'); if (p) setListPath(p); }}>选择清单</button>
            </div>
          </label>
          <label className="ext-field">
            <span>音频目录</span>
            <div className="ext-pick">
              <input value={wavDir} onChange={(e) => setWavDir(e.target.value)} placeholder="音频文件目录" />
              <button className="cs-ghost sm" onClick={async () => { const p = await pick('dir', '选择音频目录'); if (p) setWavDir(p); }}>选择目录</button>
            </div>
          </label>
          <label className="ext-field">
            <span>实验名称</span>
            <input value={expName} onChange={(e) => setExpName(e.target.value)} placeholder="exp1" />
          </label>
          <div className="ext-nums">
            <label className="ext-field">
              <span>GPT 轮数</span>
              <input type="number" min={1} max={100} value={s1Epochs} onChange={(e) => setS1Epochs(e.target.value)} />
            </label>
            <label className="ext-field">
              <span>SoVITS 轮数</span>
              <input type="number" min={1} max={100} value={s2Epochs} onChange={(e) => setS2Epochs(e.target.value)} />
            </label>
            <label className="ext-field">
              <span>GPT 批次</span>
              <input type="number" min={1} max={64} value={s1Batch} onChange={(e) => setS1Batch(e.target.value)} />
            </label>
            <label className="ext-field">
              <span>SoVITS 批次</span>
              <input type="number" min={1} max={64} value={s2Batch} onChange={(e) => setS2Batch(e.target.value)} />
            </label>
            <label className="ext-field">
              <span>LoRA 秩</span>
              <input type="number" min={4} max={256} value={loraRank} onChange={(e) => setLoraRank(e.target.value)} />
            </label>
          </div>
        </div>
        <div className="ext-actions">
          <button className="cs-ghost sm" disabled={busy || running || saving || !listPath || !wavDir || !expName} onClick={() => void runPlan()}>
            {busy && !confirming ? <Loader2 size={15} className="spin" /> : null}生成计划
          </button>
          {!confirming ? (
            <button className="cs-tonal sm" disabled={busy || running || saving || !installed || !listPath || !wavDir || !expName} onClick={() => setConfirming(true)}>
              <Play size={15} />开始训练
            </button>
          ) : (
            <>
              <button className="cs-tonal sm" disabled={busy} onClick={() => void startTrain()}>
                <AlertTriangle size={15} />确认开始训练
              </button>
              <button className="cs-ghost sm" disabled={busy} onClick={() => setConfirming(false)}>取消</button>
            </>
          )}
          {running && (
            <button className="cs-ghost sm" disabled={busy} onClick={() => void cancelTrain()}>
              <X size={15} />停止训练
            </button>
          )}
        </div>
        {confirming && <div className="set-note">训练会先停止已加载的引擎，占用 GPU 并持续较长时间。</div>}
        {error && <div className="set-note" style={{ color: 'var(--md-error)' }}>{error}</div>}
        {job && (
          <div className="ext-job">
            <div className="ext-job-head">
              <span>
                {'训练状态：'}{STATE_LABEL[job.state] || job.state}
                {job.exp_name ? ` · ${job.exp_name}` : ''}
                {typeof job.progress === 'number' ? ` · ${Math.round(job.progress)}%` : ''}
              </span>
              {job.state === 'done' && <CheckCircle2 size={16} />}
            </div>
            <div className="ext-steps">
              {(job.steps || []).map((s) => (
                <div key={s.id} className={`ext-step ${s.state}`}>
                  <span className="ext-step-dot" />
                  <span>{s.label}</span>
                  <em>{STEP_LABEL[s.state] || s.state}</em>
                </div>
              ))}
            </div>
            {job.dataset && (
              <div className="set-note">
                {'可用样本'} {job.dataset.valid_lines}
                {job.dataset.duplicate_names?.length ? ` · ${'重名'} ${job.dataset.duplicate_names.length}` : ''}
              </div>
            )}
            {job.error && <div className="set-note" style={{ color: 'var(--md-error)' }}>{job.error}</div>}
            {artifactReady && (
              <div className="ext-actions">
                {job.artifacts?.gpt && (
                  <button className="cs-ghost sm" disabled={saving} onClick={() => apply({ gpt_weights: job.artifacts!.gpt || '' })}>
                    应用 GPT 权重
                  </button>
                )}
                {job.artifacts?.sovits && (
                  <button className="cs-ghost sm" disabled={saving} onClick={() => apply({ sovits_weights: job.artifacts!.sovits || '' })}>
                    应用 SoVITS 权重
                  </button>
                )}
              </div>
            )}
            {job.log && <pre className="ext-log">{job.log}</pre>}
          </div>
        )}
      </div>
    </>
  );
}

function VoxExtras({ info, saving, apply }: ExtrasProps) {
  const [lora, setLora] = useState('');
  const [manifest, setManifest] = useState('');
  const [result, setResult] = useState<api.VoxManifestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setLora(info?.weights?.lora || '');
  }, [info?.weights?.lora]);

  const choose = async () => {
    const p = await pick('dir', '选择 LoRA 权重目录', info?.paths?.dir);
    if (!p) return;
    setLora(p);
    apply({ lora_weights: p });
  };
  const validate = async () => {
    if (!manifest.trim()) return;
    setBusy(true); setError(''); setResult(null);
    try { setResult(await api.validateVoxManifest(manifest.trim())); }
    catch (e) { setError((e as Error).message || '校验失败'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <div className="set-choice">
        <div className="set-sub">LoRA 权重</div>
        <div className="set-row">
          <div className="set-row-txt">
            <b>权重目录</b>
            <span title={lora}>{lora ? baseName(lora) : '默认权重'}</span>
          </div>
          <div className="set-row-ctl">
            <button className="cs-ghost sm" disabled={saving} onClick={() => void choose()}>选择</button>
            {lora && (
              <button
                className="cs-ghost sm"
                disabled={saving}
                onClick={() => { setLora(''); apply({ lora_weights: '' }); }}
              >
                清除
              </button>
            )}
          </div>
        </div>
        <div className="set-note">目录需包含 lora_config.json；全量微调未随引擎提供。</div>
      </div>
      <div className="set-choice">
        <div className="set-sub">训练清单</div>
        <div className="ext-pick">
          <input value={manifest} onChange={(e) => { setManifest(e.target.value); setResult(null); }} placeholder="train.jsonl" />
          <button className="cs-ghost sm" onClick={async () => { const p = await pick('file', '选择训练清单'); if (p) { setManifest(p); setResult(null); } }}>选择清单</button>
          <button className="cs-tonal sm" disabled={busy || !manifest.trim()} onClick={() => void validate()}>
            {busy ? <Loader2 size={15} className="spin" /> : null}校验
          </button>
        </div>
        {error && <div className="set-note" style={{ color: 'var(--md-error)' }}>{error}</div>}
        {result && (
          <div className="set-note" style={{ color: result.ok ? undefined : 'var(--md-error)' }}>
            <span>{'有效'} {result.valid} / {result.total}</span>
            {result.errors.slice(0, 5).map((e) => (
              <span key={`${e.line}-${e.message}`} className="set-note-line">{`第 ${e.line} 行：${e.message}`}</span>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function IndexExtras() {
  return (
    <div className="set-choice">
      <div className="set-sub">加速</div>
      <div className="set-row">
        <div className="set-row-txt">
          <b>推理后端</b>
          <span>PyTorch（默认）</span>
        </div>
        <div className="set-row-ctl"><span className="st-env-badge">当前</span></div>
      </div>
      <div className="set-row">
        <div className="set-row-txt">
          <b>vLLM</b>
          <span>未集成，需按上游独立部署</span>
        </div>
        <div className="set-row-ctl"><span className="st-env-badge">外部</span></div>
      </div>
    </div>
  );
}

export function EngineExtras(props: ExtrasProps) {
  if (props.engineId === 'gsv5') return <GsvExtras {...props} />;
  if (props.engineId === 'voxcpm') return <VoxExtras {...props} />;
  if (props.engineId === 'index25') return <IndexExtras />;
  return null;
}
