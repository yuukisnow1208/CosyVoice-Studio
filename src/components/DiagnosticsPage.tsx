import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, Check, Copy, Cpu, FolderOpen, MonitorCog, RefreshCw, Server, Zap,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import * as api from '../api';
import type { DiagnosticsPayload, DiagGpu, DiagWorker, VllmCompatInfo } from '../api';
import { providerName } from '../providers';
import { useStudio } from '../store';

const ENGINE_STATE_TEXT: Record<string, string> = {
  builtin: '内置',
  stopped: '已停止',
  loading: '加载中',
  ready: '就绪',
  error: '异常',
  needs_env: '需安装依赖',
  missing: '未安装',
};

const KEEP_MODE_TEXT: Record<string, string> = {
  always: '常驻显存',
  idle: '闲置后卸载',
  on_use: '随用随加载',
};

const WARMUP_TEXT: Record<string, string> = {
  idle: '空闲',
  loading: '加载中',
  ready: '就绪',
  error: '失败',
};

function stateText(state?: string): string {
  return state ? (ENGINE_STATE_TEXT[state] || state) : '—';
}

function stateDot(state?: string): 'ok' | 'warn' | 'bad' | undefined {
  if (!state) return undefined;
  if (state === 'ready' || state === 'builtin') return 'ok';
  if (state === 'loading') return 'warn';
  if (state === 'error' || state === 'needs_env' || state === 'missing') return 'bad';
  return undefined;
}

function dotClass(dot: 'ok' | 'warn' | 'bad'): string {
  return dot === 'ok' ? 'cs-dot-ok' : dot === 'warn' ? 'cs-dot-warn' : 'cs-dot-bad';
}

function SysRow({ label, value, dot }: { label: string; value: string; dot?: 'ok' | 'warn' | 'bad' }) {
  return (
    <div className="sys-row">
      <span>{label}</span>
      <b>
        {dot && <span className={`cs-dot ${dotClass(dot)}`} style={{ marginRight: 7 }} />}
        {value || '—'}
      </b>
    </div>
  );
}

function fmtTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function fmtFullTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts * 1000);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { hour12: false });
}

function probeText(probe?: Record<string, unknown>): string {
  if (!probe) return '';
  return Object.entries(probe)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

function optionsText(opts?: Record<string, unknown>): string {
  if (!opts) return '';
  return Object.entries(opts)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === 'boolean' ? (v ? '开' : '关') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

function uniqueList(...lists: (string[] | undefined)[]): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const item of list || []) {
      const s = String(item ?? '').trim();
      if (s && !out.includes(s)) out.push(s);
    }
  }
  return out;
}

function fmtDuration(v?: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return `${Number(v).toFixed(2)} s`;
}

function fmtMs(v?: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return `${Math.round(Number(v))} ms`;
}

function fmtRtf(v?: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(2);
}

export function DiagnosticsPage() {
  const {
    serverOnline, sysInfo, localEngine, localEngines, health, keepMode: keepModeStore, resident: residentStore,
  } = useStudio(useShallow((s) => ({
    serverOnline: s.serverOnline,
    sysInfo: s.sysInfo,
    localEngine: s.localEngine,
    localEngines: s.localEngines,
    health: s.health,
    keepMode: s.keepMode,
    resident: s.resident,
  })));

  const [diag, setDiag] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(0);
  const [copiedKey, setCopiedKey] = useState('');
  const [copyError, setCopyError] = useState('');
  const aliveRef = useRef(true);
  const inFlightRef = useRef(false);
  const copyTimer = useRef<number | null>(null);

  const load = useCallback(async (manual = false) => {
    if (!serverOnline || inFlightRef.current) return;
    inFlightRef.current = true;
    if (manual) setLoading(true);
    try {
      const payload = await api.getDiagnostics();
      if (!aliveRef.current) return;
      setDiag(payload);
      setError('');
      setUpdatedAt(Date.now());
    } catch (e: unknown) {
      if (!aliveRef.current) return;
      setError(e instanceof Error ? e.message : '读取诊断信息失败');
    } finally {
      inFlightRef.current = false;
      if (aliveRef.current && manual) setLoading(false);
    }
  }, [serverOnline]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!serverOnline) {
      setLoading(false);
      return;
    }
    void load();
    const id = window.setInterval(() => { void load(); }, 5000);
    return () => window.clearInterval(id);
  }, [serverOnline, load]);

  const copy = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setCopyError('');
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedKey(''), 1600);
    } catch {
      setCopyError('复制失败，请手动复制路径');
    }
  };

  const device = diag?.device;
  const gpus: DiagGpu[] = diag?.gpus?.length ? diag.gpus : (sysInfo?.gpus || []);
  const activeDevice = device?.active || health?.device || '';
  const devicePref = device?.pref || '';
  const torchVer = device?.torch || sysInfo?.pytorch || '';
  const cudaRuntime = device?.cuda_runtime || sysInfo?.cuda_runtime || '';
  const torchAlloc = Number(diag?.torch_alloc_gb ?? sysInfo?.torch_alloc_gb ?? 0) || 0;
  const keepMode = diag?.keep_mode || keepModeStore || '';
  const resident = diag?.resident || residentStore || '';
  const warmup = diag?.warmup;
  const warmupState = warmup?.state || health?.warmup || '';
  const warmupSecs = Number(warmup?.secs ?? health?.warmup_secs ?? 0) || 0;
  const warmupError = warmup?.error || health?.warmup_error || '';
  const modelLoaded = diag?.model?.loaded ?? health?.loaded ?? false;
  const modelId = diag?.model?.id || health?.model || '';
  const engineId = diag?.local_engine || localEngine;
  const engineStatus: { state?: string; variant?: string; error?: string } | null =
    diag?.local_engine_status || localEngines.find((e) => e.id === engineId) || null;
  const engineState = engineStatus?.state || '';
  const engineVariant = engineStatus?.variant || '';
  const engineError = engineStatus?.error || '';
  const workers = Object.entries(diag?.workers || {});
  const rawVllm = diag?.index25_vllm;
  const vllm: VllmCompatInfo | null = rawVllm && Object.keys(rawVllm).length > 0 ? rawVllm : null;
  const tasks = diag?.recent_tasks || [];
  const fallbacks = diag?.fallbacks || [];
  const logs = diag?.logs;
  const mainLog = logs?.dir || '';
  const workerLogs = Object.entries(logs?.engine_workers || {}).filter(([, path]) => !!path);

  const devicePrefText = !devicePref
    ? '—'
    : devicePref === 'auto' ? '自动' : devicePref === 'cpu' ? 'CPU' : devicePref.toUpperCase();
  const gpuText = gpus.length
    ? gpus.map((g) => {
      const name = g.name || 'GPU';
      const vram = g.vram_used_gb >= 0 && g.vram_total_gb > 0
        ? `${g.vram_used_gb} / ${g.vram_total_gb} GB`
        : `${g.vram_gb} GB`;
      const util = g.util_pct >= 0 ? ` · ${g.util_pct}%` : '';
      return `${name}${gpus.length > 1 ? ` [${g.index}]` : ''} · ${vram}${util}`;
    }).join('　')
    : '未检测到';
  const warmupDot = warmupState === 'ready' ? 'ok' : warmupState === 'loading' ? 'warn' : warmupState === 'error' ? 'bad' : undefined;
  const warmupText = (WARMUP_TEXT[warmupState] || warmupState || '—') + (warmupSecs > 0 ? ` · ${warmupSecs.toFixed(1)}s` : '');
  const modelText = modelLoaded ? (modelId || '已加载') : '未加载';
  const engineName = providerName(engineId) || engineId || '—';
  const idleText = serverOnline ? (error ? '读取失败' : '正在读取…') : '后端离线';

  return (
    <div>
      <div className="settings-lead diag-top">
        <span className={`cs-dot ${serverOnline ? 'cs-dot-ok' : 'cs-dot-bad'}`} />
        <span>{serverOnline ? '后端已连接' : '后端离线'}</span>
        <span>· 每 5 秒自动刷新{updatedAt ? ` · 更新于 ${fmtTime(updatedAt / 1000)}` : ''}</span>
        <span>· 仅本机展示，不上传遥测</span>
        <span className="diag-top-actions">
          <button className="cs-ghost sm" disabled={!serverOnline || loading} onClick={() => void load(true)}>
            <RefreshCw size={16} className={loading ? 'spin' : ''} />刷新
          </button>
        </span>
      </div>

      {!serverOnline && (
        <div className="set-card" style={{ marginBottom: 12 }}>
          <div className="set-empty">
            <span className="cs-dot cs-dot-bad" style={{ marginRight: 8 }} />
            推理服务离线，无法读取实时诊断{diag ? '（以下为上次快照）' : ''}。
          </div>
        </div>
      )}
      {error && (
        <div className="set-note" style={{ color: 'var(--md-error)' }}>
          刷新失败：{error}{diag ? '（显示上次快照）' : ''}
        </div>
      )}
      {copyError && (
        <div className="set-note" style={{ color: 'var(--md-error)' }}>{copyError}</div>
      )}

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><MonitorCog size={20} /></span>
          <div>
            <b>设备与显存</b>
            <span>当前设备、GPU 显存、常驻模式与预热状态</span>
          </div>
        </div>
        <div className="set-card">
          <div className="sys-grid">
            <SysRow label="当前设备" value={activeDevice || '—'} dot={activeDevice ? 'ok' : 'bad'} />
            <SysRow label="设备偏好" value={devicePrefText} />
            <SysRow label="PyTorch" value={torchVer || '—'} />
            <SysRow label="CUDA Runtime" value={cudaRuntime || '未安装'} />
            <SysRow label="常驻模式" value={`${resident || '—'} · ${KEEP_MODE_TEXT[keepMode] || keepMode || '—'}`} />
            <SysRow label="预热状态" value={warmupText} dot={warmupDot} />
            <SysRow label={gpus.length > 1 ? `GPU 显存（${gpus.length} 张）` : 'GPU 显存'} value={gpuText} />
            <SysRow label="本进程显存" value={torchAlloc > 0 ? `${torchAlloc.toFixed(2)} GB` : '0 GB'} />
            <SysRow label="显卡驱动" value={gpus[0]?.driver || sysInfo?.driver || '—'} />
          </div>
          {warmupError && (
            <div className="diag-err" style={{ padding: '0 20px 14px' }}>预热错误：{warmupError}</div>
          )}
        </div>
      </section>

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><Server size={20} /></span>
          <div>
            <b>模型与引擎</b>
            <span>模型加载状态与本地引擎状态</span>
          </div>
        </div>
        <div className="set-card">
          <div className="sys-grid">
            <SysRow label="推理模型" value={modelText} dot={modelLoaded ? 'ok' : 'bad'} />
            <SysRow label="本地引擎" value={engineName} />
            <SysRow label="引擎状态" value={stateText(engineState)} dot={stateDot(engineState)} />
            <SysRow label="模型版本" value={engineVariant || '—'} />
          </div>
          {engineError && (
            <div className="diag-err" style={{ padding: '0 20px 14px' }}>引擎错误：{engineError}</div>
          )}
        </div>
      </section>

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><Cpu size={20} /></span>
          <div>
            <b>Worker 诊断</b>
            <span>状态、探测、生效选项与回退</span>
          </div>
        </div>
        <div className="set-card">
          {workers.length === 0 ? (
            <div className="set-empty">{diag ? '暂无 worker 诊断' : idleText}</div>
          ) : workers.map(([id, w]: [string, DiagWorker]) => {
            const name = w.name || providerName(id) || id;
            const fb = uniqueList(w.fallbacks, w.last_fallbacks);
            const probe = probeText(w.probe);
            const active = optionsText(w.active_options);
            const requested = optionsText(w.requested_options);
            const dot = stateDot(w.state);
            const err = w.error || '';
            return (
              <div className="diag-worker" key={id}>
                <div className="diag-worker-head">
                  {dot && <span className={`cs-dot ${dotClass(dot)}`} />}
                  <b>{name}</b>
                  <span className="cs-tag">{stateText(w.state)}</span>
                  {w.builtin && <span className="cs-tag">内置</span>}
                </div>
                {err && <div className="diag-err">错误：{err}</div>}
                {probe && <div className="diag-meta">探测：<code className="diag-mono">{probe}</code></div>}
                {active && <div className="diag-meta">生效选项：<code className="diag-mono">{active}</code></div>}
                {requested && requested !== active && (
                  <div className="diag-meta">请求选项：<code className="diag-mono">{requested}</code></div>
                )}
                {fb.length > 0 && <div className="diag-warn">回退：{fb.join('；')}</div>}
              </div>
            );
          })}
        </div>
      </section>

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><Zap size={20} /></span>
          <div>
            <b>IndexTTS vLLM 检测</b>
            <span>实验性推理模式可用性</span>
          </div>
        </div>
        <div className="set-card">
          {!vllm ? (
            <div className="set-empty">{diag ? '未检测到 vLLM 信息' : idleText}</div>
          ) : (
            <>
              <div className="sys-grid">
                <SysRow label="可用状态" value={vllm.available ? '可用' : '不可用'} dot={vllm.available ? 'ok' : 'bad'} />
                <SysRow label="已安装" value={vllm.installed ? '是' : '否'} />
                <SysRow label="兼容" value={vllm.compatible ? '是' : '否'} />
                <SysRow label="版本" value={vllm.version || '—'} />
              </div>
              <div
                className="set-note"
                style={{ padding: '0 20px 14px', marginTop: 0, color: vllm.available ? undefined : 'var(--md-error)' }}
              >
                原因：{vllm.reason || '—'}
              </div>
            </>
          )}
        </div>
      </section>

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><Activity size={20} /></span>
          <div>
            <b>最近任务</b>
            <span>最近合成耗时、RTF、回退与失败原因</span>
          </div>
        </div>
        <div className="set-card">
          {tasks.length === 0 ? (
            <div className="set-empty">{diag ? '暂无任务记录' : idleText}</div>
          ) : (
            <div className="diag-table-wrap">
              <table className="diag-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>引擎</th>
                    <th className="diag-num">字数</th>
                    <th className="diag-num">时长</th>
                    <th className="diag-num">耗时</th>
                    <th className="diag-num">RTF</th>
                    <th>状态</th>
                    <th>错误 / 回退</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t, idx) => (
                    <tr key={`${t.ts}-${idx}`}>
                      <td className="diag-nowrap" title={fmtFullTime(t.ts)}>{fmtTime(t.ts)}</td>
                      <td>{providerName(t.engine) || t.engine || '—'}</td>
                      <td className="diag-num">{t.text_len}</td>
                      <td className="diag-num">{fmtDuration(t.duration)}</td>
                      <td className="diag-num">{fmtMs(t.total_ms)}</td>
                      <td className="diag-num">{fmtRtf(t.rtf)}</td>
                      <td className="diag-nowrap">
                        <span className={`cs-tag${t.ok ? ' hl' : ''}`}>{t.ok ? '成功' : '失败'}</span>
                      </td>
                      <td>
                        {t.error && <div className="diag-err">{t.error}</div>}
                        {t.fallbacks?.length > 0 && <div className="diag-warn">回退：{t.fallbacks.join('；')}</div>}
                        {!t.error && !(t.fallbacks?.length > 0) && '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><AlertTriangle size={20} /></span>
          <div>
            <b>回退日志</b>
            <span>实验性能力或兼容性回退记录</span>
          </div>
        </div>
        <div className="set-card">
          {fallbacks.length === 0 ? (
            <div className="set-empty">{diag ? '暂无回退记录' : idleText}</div>
          ) : (
            <div className="diag-table-wrap">
              <table className="diag-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>引擎</th>
                    <th>原因</th>
                  </tr>
                </thead>
                <tbody>
                  {fallbacks.map((f, idx) => (
                    <tr key={`${f.ts}-${idx}`}>
                      <td className="diag-nowrap" title={fmtFullTime(f.ts)}>{fmtTime(f.ts)}</td>
                      <td>{providerName(f.engine) || f.engine || '—'}</td>
                      <td className="diag-warn">{f.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="set-block">
        <div className="set-block-head">
          <span className="set-block-icon"><FolderOpen size={20} /></span>
          <div>
            <b>日志位置</b>
            <span>仅本机展示，不上传遥测</span>
          </div>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div className="set-row-txt">
              <b>推理服务主日志目录</b>
              <span className="diag-path">{mainLog || '—'}</span>
            </div>
            <div className="set-row-ctl">
              {typeof window !== 'undefined' && window.studio?.backend ? (
                <button className="cs-ghost sm" onClick={() => { void window.studio?.backend?.openLog(); }}>
                  打开日志
                </button>
              ) : null}
              <button className="cs-ghost sm" disabled={!mainLog} onClick={() => void copy(mainLog, 'main')}>
                {copiedKey === 'main' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'main' ? '已复制' : '复制'}
              </button>
            </div>
          </div>
          {workerLogs.length === 0 ? (
            <div className="set-row">
              <div className="set-row-txt">
                <b>引擎 Worker 日志</b>
                <span>暂无 worker 日志路径</span>
              </div>
            </div>
          ) : workerLogs.map(([eid, path]) => (
            <div className="set-row" key={eid}>
              <div className="set-row-txt">
                <b>{providerName(eid) || eid} 日志</b>
                <span className="diag-path">{path}</span>
              </div>
              <div className="set-row-ctl">
                <button className="cs-ghost sm" onClick={() => void copy(path, `worker-${eid}`)}>
                  {copiedKey === `worker-${eid}` ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === `worker-${eid}` ? '已复制' : '复制'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
