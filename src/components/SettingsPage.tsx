import { useEffect, useRef, useState } from 'react';
import {
  Loader2, HardDrive, Timer, Zap, MemoryStick, Cpu, Gauge, MonitorCog, Server,
  CloudDownload, AppWindow, Settings, Cloud, Info, Pause, Play, X, BookOpen, Activity,
} from 'lucide-react';
import * as api from '../api';
import { useStudio } from '../store';
import type { SettingsTab } from '../store';
import { Switch } from './Switch';
import type { KeepMode, DevicePref } from '../api';
import { HelpTip } from './HelpTip';
import { confirmDownload } from '../downloadSession';
import { CloudSettings } from './CloudSettings';
import { AboutPage } from './AboutPage';
import { DownloadsPage } from './DownloadsPage';
import { PillTabs } from './PillTabs';
import type { PillTabItem } from './PillTabs';
import { providerById, providerName, providerVariantLabel } from '../providers';
import { cloudEngineName } from '../cloud/engines';
import { EngineExtras } from './EngineExtras';
import { DictionaryEditor } from './DictionaryEditor';
import { DiagnosticsPage } from './DiagnosticsPage';
import type { UnifiedProviderStatus } from '../types';
import { useShallow } from 'zustand/react/shallow';

const MODES: { id: KeepMode; title: string; desc: string; icon: typeof Zap }[] = [
  { id: 'always', title: '常驻显存', desc: '模型始终加载在显存中，响应最快（约 9 GB 显存）', icon: Zap },
  { id: 'idle', title: '闲置 5 分钟后卸载', desc: '使用后保留 5 分钟，之后自动释放显存，再次合成需短暂上载', icon: Timer },
  { id: 'on_use', title: '随用随加载', desc: '每次合成前上载、用完立即释放显存，空闲时占用最低', icon: HardDrive },
];

const SETTING_TABS: PillTabItem<SettingsTab>[] = [
  { id: 'studio', title: 'Studio设置', icon: Settings },
  { id: 'perf', title: '推理性能', icon: Gauge },
  { id: 'cloud', title: '云端服务', icon: Cloud },
  { id: 'dictionary', title: '朗读词典', icon: BookOpen },
  { id: 'diagnostics', title: '诊断', icon: Activity },
  { id: 'downloads', title: '下载管理', icon: CloudDownload },
  { id: 'about', title: '详情', icon: Info },
];

interface BackendDiag {
  running: boolean;
  port: number;
  lastError: string;
  logPath: string;
  logPrev: string;
  phase: 'starting' | 'ready' | 'stopped' | 'error';
  startedAt: number | null;
  hint: string;
  python: string;
  pythonExists: boolean;
  codeDir: string;
  envKind: 'gpu' | 'cpu' | 'none';
  envPath: string;
}

function SysRow({ label, value, dot }: { label: string; value: string; dot?: 'ok' | 'bad' | 'warn' }) {
  return (
    <div className="sys-row">
      <span>{label}</span>
      <b>
        {dot && <span className={`cs-dot ${dot === 'ok' ? 'cs-dot-ok' : dot === 'warn' ? 'cs-dot-warn' : 'cs-dot-bad'}`} style={{ marginRight: 7 }} />}
        {value || '—'}
      </b>
    </div>
  );
}

/**
 * 设置 — horizontal pill sub-pages (same nav as 对外服务). Each sub-page shows
 * all its options directly, no collapse toggles; 详情 lives here as the last tab.
 */
export function SettingsPage() {
  const {
    health, serverOnline, serverPhase, serverSince,
    keepMode, setKeepMode, keepSaving, resident, refreshResidency,
    devicePref, setDevicePref, activeDevice, devices, deviceSaving,
    inferEngine, engines, engineSaving, setInferEngine, torchFp16, setTorchFp16, ovModelDir,
    sysInfo, loadSystemInfo,
    engine, localEngine, localEngines, localEngineSaving, localEngineError, setLocalEngineConfig,
    reconnectBackend, settingsTab: tab, openSettings: setTab, dictionary, setDictionary,
  } = useStudio(useShallow((s) => ({ health: s.health, serverOnline: s.serverOnline, serverPhase: s.serverPhase, serverSince: s.serverSince, keepMode: s.keepMode, setKeepMode: s.setKeepMode, keepSaving: s.keepSaving, resident: s.resident, refreshResidency: s.refreshResidency, devicePref: s.devicePref, setDevicePref: s.setDevicePref, activeDevice: s.activeDevice, devices: s.devices, deviceSaving: s.deviceSaving, inferEngine: s.inferEngine, engines: s.engines, engineSaving: s.engineSaving, setInferEngine: s.setInferEngine, torchFp16: s.torchFp16, setTorchFp16: s.setTorchFp16, ovModelDir: s.ovModelDir, sysInfo: s.sysInfo, loadSystemInfo: s.loadSystemInfo, engine: s.engine, localEngine: s.localEngine, localEngines: s.localEngines, localEngineSaving: s.localEngineSaving, localEngineError: s.localEngineError, setLocalEngineConfig: s.setLocalEngineConfig, reconnectBackend: s.reconnectBackend, settingsTab: s.settingsTab, openSettings: s.openSettings, dictionary: s.dictionary, setDictionary: s.setDictionary })));
  const [backendStatus, setBackendStatus] = useState<{ autoLoad: boolean } | null>(null);
  const [backendMsg, setBackendMsg] = useState('');
  const [diag, setDiag] = useState<BackendDiag | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [envProv, setEnvProv] = useState<UnifiedProviderStatus | null>(null);
  const [envSaving, setEnvSaving] = useState(false);
  const [envError, setEnvError] = useState('');
  const [tick, setTick] = useState(0);
  const [closePrefs, setClosePrefs] = useState<{ action: 'minimize' | 'quit'; asked: boolean } | null>(null);
  const closeAction = closePrefs?.action ?? 'minimize';
  const closeAsked = closePrefs?.asked ?? false;

  useEffect(() => {
    let alive = true;
    void window.studio?.win?.closePrefs?.().then((p) => { if (alive) setClosePrefs(p); }).catch(() => { /* browser build */ });
    return () => { alive = false; };
  }, []);

  const chooseCloseAction = (action: 'minimize' | 'quit') => {
    setClosePrefs({ action, asked: true });
    void window.studio?.win?.setCloseAction?.(action).then((p) => setClosePrefs(p)).catch(() => { /* browser build */ });
  };

  // OpenVINO graphs are a separate 2.7 GB download, offered right where the
  // engine is picked — making the user hunt for it in the wizard would be worse.
  const [ovBusy, setOvBusy] = useState(false);
  const [ovPaused, setOvPaused] = useState(false);
  const [ovCancelling, setOvCancelling] = useState(false);
  const [ovProg, setOvProg] = useState<import('../types').DlProgress | null>(null);
  const [ovMsg, setOvMsg] = useState('');
  const ovDeferredRef = useRef<{ promise: Promise<'resume' | 'cancel'>; resolve: (a: 'resume' | 'cancel') => void } | null>(null);
  useEffect(() => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl) return;
    b.dl.onProgress((p) => { if (p.job === 'ov') setOvProg(p); });
  }, []);
  const startOv = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl || ovBusy || useStudio.getState().installJob) return;
    const ok = await confirmDownload({
      title: '下载 OpenVINO 模型',
      message: '将从 ModelScope 下载 OpenVINO 模型（约 2.7 GB）。下载过程中可暂停或取消，取消会自动删除临时文件。确定开始吗？',
    });
    if (!ok) return;
    setOvBusy(true);
    setOvPaused(false);
    setOvCancelling(false);
    setOvMsg('');
    for (;;) {
      let resolve!: (a: 'resume' | 'cancel') => void;
      const promise = new Promise<'resume' | 'cancel'>((r) => { resolve = r; });
      ovDeferredRef.current = { promise, resolve };
      const r = await b.dl.start('ov');
      if (r.ok) {
        ovDeferredRef.current = null;
        setOvBusy(false); setOvPaused(false); setOvCancelling(false);
        setOvProg(null);
        await refreshResidency();
        return;
      }
      if (r.message === '已暂停') {
        const action = await promise;
        ovDeferredRef.current = null;
        if (action === 'resume') {
          setOvPaused(false);
          setOvMsg('');
          continue;
        }
        setOvCancelling(true);
        await b.dl.cancel();
        setOvBusy(false); setOvPaused(false); setOvCancelling(false);
        setOvProg(null); setOvMsg('');
        return;
      }
      ovDeferredRef.current = null;
      setOvBusy(false); setOvPaused(false); setOvCancelling(false);
      setOvProg(null);
      if (r.message !== '已取消') setOvMsg(r.message || '下载失败');
      else setOvMsg('');
      return;
    }
  };
  const pauseOv = () => {
    setOvPaused(true);
    void window.studio?.dl.pause();
  };
  const resumeOv = () => {
    setOvPaused(false);
    ovDeferredRef.current?.resolve('resume');
  };
  const cancelOv = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl) return;
    if (ovPaused) {
      setOvPaused(false);
      ovDeferredRef.current?.resolve('cancel');
      return;
    }
    setOvCancelling(true);
    await b.dl.cancel();
  };
  const needsOv = engines.some((e) => e.id !== 'torch' && !e.available && e.reason.includes('OpenVINO 模型'));

  // 1 s heartbeat only while the backend is booting, so "已等待 12s" is real
  useEffect(() => {
    if (serverOnline || serverPhase !== 'starting') return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [serverOnline, serverPhase]);

  const booting = !serverOnline && serverPhase === 'starting';
  const bootSecs = booting && serverSince ? Math.max(0, Math.round((Date.now() - serverSince) / 1000)) : 0;
  void tick;

  const refreshDiag = async () => {
    try { setDiag(await window.studio?.backend.diagnostics() ?? null); } catch { /* browser build */ }
  };

  useEffect(() => {
    void window.studio?.backend.status().then(setBackendStatus);
    void refreshDiag();
  }, []);

  // While the service is down, keep the failure reason fresh — the whole point
  // is that "未连接" alone tells the user nothing.
  useEffect(() => {
    if (serverOnline) return;
    const t = setInterval(() => { void refreshDiag(); }, 4000);
    return () => clearInterval(t);
  }, [serverOnline]);

  const gpuLabel = sysInfo?.gpus.length ? 'CUDA' : '';

  useEffect(() => {
    void loadSystemInfo();
    const t1 = setInterval(() => void refreshResidency(), 5000);
    const t2 = setInterval(() => void loadSystemInfo(), 5000);
    return () => { clearInterval(t1); clearInterval(t2); };
  }, [refreshResidency, loadSystemInfo]);

  const modelLabel = (id: string | undefined): string => {
    if (!id) return '—';
    if (id === 'llm.rl.pt') return 'CosyVoice3 · RL';
    if (id === 'llm.pt') return 'CosyVoice3 · Base';
    return id;
  };

  const cloudActive = engine !== 'local';
  const cloudLabel = engine !== 'local' ? cloudEngineName(engine) : '';
  const localEngineLabel = providerName(localEngine);
  const localProvider = providerById(localEngine);
  const workerId: string | null = localProvider && !localProvider.builtin ? localEngine : null;
  const activeExtInfo = workerId ? localEngines.find((e) => e.id === workerId) : undefined;
  const extInstalled = !!activeExtInfo && activeExtInfo.installed && !activeExtInfo.needs_env;
  const variantField = (localProvider?.param_schema || []).find((f) => f.type === 'variant');
  const variants = localProvider?.variants || [];
  const extVariant = (activeExtInfo as ({ variant?: string } | undefined))?.variant
    || localProvider?.default_variant
    || variants[0]?.id
    || '';
  const extModelLabel = variantField ? providerVariantLabel(localEngine, extVariant) : '';
  const gpuRank = (id: string) => (id.startsWith('cuda') ? 0 : 1);
  const deviceChoices = devices
    .filter((d) => d.id !== 'auto')
    .sort((a, b) => gpuRank(a.id) - gpuRank(b.id) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const firstCuda = deviceChoices.find((d) => d.id.startsWith('cuda') && d.available);
  const resolvedDevicePref: DevicePref = devicePref === 'auto'
    ? (firstCuda ? (firstCuda.id as DevicePref) : 'cpu')
    : devicePref;
  const rawExtDevice = activeExtInfo?.device || 'auto';
  const extDevice = rawExtDevice === 'auto'
    ? (firstCuda?.id || (deviceChoices.length ? 'cpu' : 'auto'))
    : rawExtDevice === 'cuda' ? 'cuda:0' : rawExtDevice;
  const extDeviceLabel = (id: string) => {
    if (!id || id === 'auto') return '自动设备';
    if (id === 'cpu') return 'CPU';
    if (id.startsWith('cuda')) return `GPU${id.slice(4)}`;
    return id;
  };
  const extStateText = !activeExtInfo
    ? '尚未读取引擎状态'
    : !activeExtInfo.installed
      ? (activeExtInfo.needs_env ? '缺少运行环境' : '尚未安装')
      : activeExtInfo.needs_env
        ? '缺少运行环境'
        : activeExtInfo.state === 'loading'
          ? '正在加载'
          : activeExtInfo.state === 'error'
            ? `启动失败：${activeExtInfo.error || '请检查配置或模型文件'}`
            : '已就绪';
  const applyExtConfig = (patch: Record<string, string>) => {
    if (workerId) void setLocalEngineConfig(workerId, patch);
  };
  const engineOptionLabel = (id: string) => engines.find((e) => e.id === id)?.label ?? id;
  const activeEngineText = cloudActive
    ? `云端 · ${cloudLabel}`
    : workerId
      ? `本地 · ${localEngineLabel}${variantField ? ` · ${extModelLabel}` : ''}`
      : `本地 · ${localEngineLabel} · ${inferEngine === 'torch' ? 'PyTorch' : engineOptionLabel(inferEngine)}`;
  const activeModelText = cloudActive
    ? `云端服务模型（${cloudLabel}）`
    : workerId
      ? (variantField ? `${localEngineLabel} · ${extModelLabel}` : localEngineLabel)
      : inferEngine.startsWith('ov')
        ? 'CosyVoice3 · OV（OpenVINO）'
        : `${modelLabel(health?.model)}${health?.model_version?.includes('2512') ? ' · 2512 版' : ''}`;
  const perfLead = cloudActive
    ? `当前使用云端引擎：${cloudLabel}`
    : workerId
      ? `当前生效：${localEngineLabel}${variantField ? ` · ${extModelLabel}` : ''} · ${extDeviceLabel(extDevice)}${localEngineSaving ? ' · 正在应用并重启引擎…' : ''}`
      : inferEngine !== 'torch'
        ? `当前生效：${engineOptionLabel(inferEngine)} · OpenVINO 图常驻内存`
        : `当前生效：${activeDevice === 'cuda' ? `${gpuLabel} ${activeDevice}` : 'CPU'} · ${resident === 'cuda' ? '模型常驻显存' : '模型已释放'}`;

  const envProviderId = workerId || 'cosyvoice';
  const loadEnvStatus = async () => {
    const bridge = typeof window !== 'undefined' ? window.studio?.providers : undefined;
    if (!bridge) { setEnvProv(null); return; }
    try {
      const list = await bridge.status();
      setEnvProv(list.find((p) => p.id === envProviderId) || null);
    } catch { /* ignore */ }
  };
  useEffect(() => {
    let alive = true;
    setEnvError('');
    const bridge = typeof window !== 'undefined' ? window.studio?.providers : undefined;
    if (!bridge) { setEnvProv(null); return; }
    const load = () => {
      void bridge.status()
        .then((list) => { if (alive) setEnvProv(list.find((p) => p.id === envProviderId) || null); })
        .catch(() => { /* ignore */ });
    };
    load();
    const t = setInterval(load, 4000);
    return () => { alive = false; clearInterval(t); };
  }, [envProviderId]);

  const envVenv = envProv?.paths?.venv || '';
  const envManaged = !!envProv && (!workerId || /[\\/]env(?:-gpu|-cpu)?$/.test(envVenv));
  const bothEnvInstalled = envManaged && !!envProv?.env.gpuInstalled && !!envProv?.env.cpuInstalled;
  const runtimeEnvKind: 'gpu' | 'cpu' | '' =
    envProv?.env.kind === 'gpu' || envProv?.env.kind === 'cpu' ? envProv.env.kind : '';
  const switchEnvKind = async (kind: 'gpu' | 'cpu') => {
    if (!envProv || envSaving || runtimeEnvKind === kind) return;
    const compatible = kind === 'gpu' ? envProv.env.gpuCompatible !== false : envProv.env.cpuCompatible !== false;
    if (!compatible) return;
    setEnvSaving(true);
    setEnvError('');
    try {
      if (workerId) {
        const ok = await setLocalEngineConfig(workerId, { env_kind: kind });
        if (!ok) throw new Error(useStudio.getState().localEngineError || '切换运行环境失败');
      } else {
        const r = await window.studio?.providers.useEnv('cosyvoice', kind);
        if (!r?.ok) throw new Error(r?.message || '切换运行环境失败');
        await refreshDiag();
      }
      await loadEnvStatus();
    } catch (e) {
      setEnvError(e instanceof Error ? e.message : '切换运行环境失败');
    } finally {
      setEnvSaving(false);
    }
  };
  const envChoice = bothEnvInstalled ? (
    <div className="set-choice">
      <div className="set-sub">运行环境</div>
      <div className="set-modes" role="radiogroup" aria-label="运行环境">
        {(['gpu', 'cpu'] as const).map((kind) => {
          const compatible = kind === 'gpu' ? envProv?.env.gpuCompatible !== false : envProv?.env.cpuCompatible !== false;
          return (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={runtimeEnvKind === kind}
              className={`set-mode ${runtimeEnvKind === kind ? 'on' : ''}`}
              disabled={envSaving || !compatible}
              onClick={() => void switchEnvKind(kind)}
            >
              <span className="set-mode-icon">{kind === 'gpu' ? <Zap size={20} /> : <Cpu size={20} />}</span>
              <span className="set-mode-txt">
                <b>{kind === 'gpu' ? 'GPU 运行环境' : 'CPU 运行环境'}</b>
              </span>
              <span className={`set-radio ${runtimeEnvKind === kind ? 'on' : ''}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {envError && (
        <div className="set-note" style={{ color: 'var(--md-error)', padding: '10px 20px 14px', marginTop: 0 }}>
          {envError}
        </div>
      )}
    </div>
  ) : envError ? (
    <div className="set-note" style={{ color: 'var(--md-error)' }}>{envError}</div>
  ) : null;

  const DEVICE_DESC: Record<string, string> = {
    auto: '有 NVIDIA 显卡（CUDA）时用 GPU，没有则用 CPU',
    cpu: '不依赖显卡，速度较慢',
  };
  const deviceTitle = (d: (typeof devices)[number]) =>
    d.id.startsWith('cuda') ? `GPU${d.id.slice(4)}` : d.label;
  const deviceDesc = (d: (typeof devices)[number]) => {
    if (inferEngine !== 'torch') return '由 OpenVINO 引擎接管';
    if (d.id.startsWith('cuda')) {
      return d.available
        ? `${d.label}${d.name ? ' · ' + d.name : ''}（CUDA 加速）`
        : '未检测到可用 GPU（CUDA）';
    }
    return DEVICE_DESC[d.id] || '';
  };

  return (
    <div className="settings-wrap settings-page">
      <div className="st-service-top settings-top">
        <div className="st-service-title">
          <h1 className="cs-h1">
            设置
            <HelpTip
              label="设置：查看说明"
              text="后端状态、推理性能与环境信息都在这里。绝大多数选项保持默认即可；后端连不上时看第一个子页「Studio设置」。"
            />
          </h1>
        </div>
        <PillTabs tabs={SETTING_TABS} active={tab} onChange={setTab} ariaLabel="设置" />
      </div>

      <div className="settings-body" role="tabpanel" key={tab}>
        {/* ---------- Studio 设置 ---------- */}
        {tab === 'studio' && (
          <>
            <section className="set-block">
              <div className="set-block-head">
                <span className="set-block-icon"><Server size={20} /></span>
                <div>
                  <b>推理服务</b>
                  <span>{serverOnline ? '后端已连接，可以正常合成' : booting ? '正在启动，通常需要 15–60 秒' : '后端没有运行'}</span>
                </div>
              </div>
              <div className="set-card">
                <div className="set-row">
                  <div className="set-row-txt">
                    <b>后端连接</b>
                    <span>{serverOnline ? `FastAPI 已连接 · 端口 ${diag?.port ?? '—'}` : booting ? `启动中${bootSecs ? `，已等待 ${bootSecs}s` : '…'}` : '未连接'}</span>
                  </div>
                  <div className="set-row-ctl">
                    <span className={`cs-dot ${serverOnline ? 'cs-dot-ok' : booting ? 'cs-dot-warn' : 'cs-dot-bad'}`} />
                    <button className="cs-ghost sm" disabled={diagBusy} onClick={async () => {
                      setDiagBusy(true);
                      const ok = await reconnectBackend();
                      await refreshDiag();
                      setDiagBusy(false);
                      if (!ok) setBackendMsg('后端仍未启动，请查看日志末尾的错误');
                    }}>
                      {diagBusy ? <><Loader2 size={18} className="spin" />正在重启…</> : '重启后端'}
                    </button>
                    <button className="cs-ghost sm" onClick={() => { void window.studio?.backend.openLog(); }}>打开日志</button>
                  </div>
                </div>
                <div className="set-row">
                  <div className="set-row-txt">
                    <b>打开软件时自动加载上次使用的本地模型</b>
                  </div>
                  <div className="set-row-ctl">
                    <Switch on={backendStatus?.autoLoad ?? true} label="打开软件时自动加载模型" onChange={(v) => {
                      setBackendStatus((st) => (st ? { ...st, autoLoad: v } : st));
                      void api.postSettings({ auto_load: v });
                    }} />
                  </div>
                </div>

                {booting && (
                  <div className="st-boot">
                    <div className="st-boot-head">
                      <b>后端正在启动</b>
                      <span>首次启动要导入 PyTorch 并加载模型，通常需要 15–60 秒，请不要重复点击重启。</span>
                    </div>
                    <div className="st-boot-bar"><i style={{ animationDelay: '0s' }} /><i style={{ animationDelay: '0.16s' }} /><i style={{ animationDelay: '0.32s' }} /></div>
                    <div className="st-diag-meta">
                      <span>{diag?.hint || '正在初始化推理运行时…'}</span>
                      <span>已等待 {bootSecs}s</span>
                      <span>端口 {diag?.port ?? '—'}</span>
                    </div>
                  </div>
                )}

                {!serverOnline && !booting && (
                  <div className="st-diag">
                    <div className="st-diag-head">
                      <b>后端启动失败</b>
                      <span>环境已就绪，但推理进程没起来。下面是主进程捕获到的原因：</span>
                    </div>
                    <pre className="st-diag-err">{diag?.lastError || '尚未收到错误信息，可点「重启后端」再试一次。'}</pre>
                    <div className="st-diag-meta">
                      <span>环境：{diag?.envKind === 'none' ? '未检测到' : diag?.envKind === 'gpu' ? 'GPU' : 'CPU'}</span>
                      <span>Python：{diag ? (diag.pythonExists ? '已就绪' : '缺失') : '—'}</span>
                      <span>端口：{diag?.port ?? '—'}</span>
                    </div>
                    <div className="st-diag-actions">
                      <button className="cs-primary" disabled={diagBusy} onClick={async () => {
                        setDiagBusy(true);
                        const ok = await reconnectBackend();
                        await refreshDiag();
                        setDiagBusy(false);
                        if (!ok) setBackendMsg('后端仍未启动，请查看日志末尾的错误');
                      }}>
                        {diagBusy ? '正在重启…' : '重启后端'}
                      </button>
                      <button className="cs-ghost" onClick={() => { void window.studio?.backend.openLog(); }}>
                        打开日志
                      </button>
                      <button className="cs-ghost" onClick={() => { void window.studio?.backend.openLog('prev'); }}>
                        上次启动日志
                      </button>
                    </div>
                  </div>
                )}
              </div>
              {backendMsg && <div className="set-note">{backendMsg}</div>}
            </section>

            <section className="set-block">
              <div className="set-block-head">
                <span className="set-block-icon"><AppWindow size={20} /></span>
                <div>
                  <b>窗口与关闭</b>
                  <span>选择点击主窗口关闭按钮时的行为，最小化后可随时从系统托盘恢复</span>
                </div>
              </div>
              <div className="set-card">
                <div className="set-row">
                  <div className="set-row-txt">
                    <b>关闭主窗口时直接退出软件</b>
                    <span>
                      {closeAction === 'quit'
                        ? '直接退出软件，同时停止推理服务'
                        : '关闭到最小化，隐藏到系统托盘，推理服务继续在后台运行'}
                    </span>
                  </div>
                  <div className="set-row-ctl">
                    <Switch
                      on={closeAction === 'quit'}
                      label="关闭主窗口时直接退出软件"
                      onChange={(v) => chooseCloseAction(v ? 'quit' : 'minimize')}
                    />
                  </div>
                </div>
              </div>
              <div className="set-note">
                {closeAsked
                  ? `已保存：关闭主窗口时${closeAction === 'minimize' ? '关闭到最小化（系统托盘）。' : '直接退出软件。'}`
                  : '首次关闭主窗口时会询问一次；在这里选择后将直接生效，不再询问。'}
              </div>
            </section>

            <section className="set-block">
              <div className="set-block-head">
                <span className="set-block-icon"><MonitorCog size={20} /></span>
                <div>
                  <div className="set-block-title">
                    <b>本机环境</b>
                    <HelpTip
                      label="本机环境：查看说明"
                      text="自动嗅探硬件与运行时信息。排查问题、向别人描述故障时，可以对照这里的版本号。"
                    />
                  </div>
                  <span>自动嗅探硬件与运行时信息。排查问题、向别人描述故障时，可以对照这里的版本号。</span>
                </div>
              </div>
              <div className="set-card">
                <div className="sys-grid">
                  <SysRow
                    label="后端服务"
                    value={serverOnline ? 'FastAPI 已连接' : booting ? `启动中${bootSecs ? ` ${bootSecs}s` : '…'}` : '未连接'}
                    dot={serverOnline ? 'ok' : booting ? 'warn' : 'bad'}
                  />
                  <SysRow label="当前引擎" value={activeEngineText} />
                  <SysRow label="推理模型" value={activeModelText} />
                  <SysRow label="操作系统" value={sysInfo?.os || ''} />
                  <SysRow label="CPU" value={sysInfo ? `${sysInfo.cpu.name} · ${sysInfo.cpu.cores} 线程` : ''} />
                  <SysRow label="内存" value={sysInfo ? `${sysInfo.ram_gb} GB` : ''} />
                  <SysRow
                    label={sysInfo && sysInfo.gpus.length > 1 ? `GPU（${sysInfo.gpus.length} 张）` : 'GPU'}
                    value={sysInfo?.gpus.length
                      ? sysInfo.gpus.map((g) => `${g.name}${sysInfo.gpus.length > 1 ? ` [${g.index}]` : ''}`).join('　')
                      : '未检测到'}
                  />
                  <SysRow
                    label="显存"
                    value={sysInfo?.gpus.length
                      ? sysInfo.gpus.map((g) =>
                          `${g.vram_used_gb >= 0 ? `${g.vram_used_gb} / ${g.vram_total_gb} GB` : `${g.vram_gb} GB`}` +
                          (g.util_pct >= 0 ? ` · ${g.util_pct}%` : '') +
                          (sysInfo.gpus.length > 1 ? ` [${g.index}]` : '')
                        ).join('　') + (sysInfo.torch_alloc_gb > 0 ? `（本进程 ${sysInfo.torch_alloc_gb} GB）` : '')
                      : '—'}
                  />
                  <SysRow label="显卡驱动" value={sysInfo?.driver || ''} />
                  <SysRow label="CUDA" value={sysInfo ? (sysInfo.cuda_runtime ? `Runtime ${sysInfo.cuda_runtime}` : '未安装') : ''} />
                  <SysRow label="PyTorch" value={sysInfo ? `${sysInfo.pytorch}` : ''} />
                  <SysRow label="onnxruntime" value={sysInfo?.onnxruntime || ''} />
                </div>
              </div>
            </section>
          </>
        )}

        {/* ---------- 推理性能 ---------- */}
        {tab === 'perf' && (
          <>
            <div className="settings-lead">
              <span>{perfLead}</span>
              {(deviceSaving || keepSaving || engineSaving || localEngineSaving || envSaving) && <Loader2 size={18} className="spin" style={{ marginLeft: 'auto' }} />}
            </div>
            <div className="set-card">
              {workerId ? (
                <>
                  <div className="set-choice">
                    <div className="set-sub">
                      {`本地引擎 · ${localEngineLabel}`}
                    </div>
                    {!extInstalled && (
                      <div className="set-empty">
                        {activeExtInfo?.needs_env
                          ? '该引擎缺少运行环境，请先在 设置 → 下载管理 下载运行环境。'
                          : '该引擎尚未安装，请先在 设置 → 下载管理 下载模型压缩包。'}
                      </div>
                    )}
                    <div className="set-row">
                      <div className="set-row-txt">
                        <b>{localEngineLabel}</b>
                        <span>
                          状态：{extStateText}
                          {variantField ? ` · 当前版本 ${extModelLabel}` : ''}
                        </span>
                      </div>
                      <div className="set-row-ctl">
                        {localEngineSaving && <Loader2 size={18} className="spin" />}
                        <span className={`st-env-badge ${extInstalled ? 'ok' : ''}`}>{extInstalled ? '已安装' : '未就绪'}</span>
                        <button className="cs-ghost sm" onClick={() => setTab('downloads')}>下载管理</button>
                      </div>
                    </div>
                  </div>

                  {variantField && (
                    <div className="set-choice">
                      <div className="set-sub">{variantField.label}</div>
                      <div className="set-modes" role="radiogroup" aria-label={variantField.label}>
                        {variants.map((v, idx) => (
                          <button
                            key={v.id}
                            type="button"
                            role="radio"
                            aria-checked={extVariant === v.id}
                            className={`set-mode ${extVariant === v.id ? 'on' : ''}`}
                            disabled={localEngineSaving || !extInstalled}
                            onClick={() => {
                              if (extVariant !== v.id) applyExtConfig({ variant: v.id });
                            }}
                          >
                            <span className="set-mode-icon">{idx === 0 ? <Gauge size={20} /> : <Zap size={20} />}</span>
                            <span className="set-mode-txt">
                              <b>{v.label || v.id}</b>
                            </span>
                            <span className={`set-radio ${extVariant === v.id ? 'on' : ''}`} aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {envChoice}

                  {deviceChoices.length !== 1 && (
                    <div className="set-choice">
                      <div className="set-sub">
                        {`推理设备 · ${localEngineLabel}`}
                      </div>
                      {deviceChoices.length === 0 ? (
                        <div className="set-empty">后端连接后读取可用的推理设备</div>
                      ) : (
                        <div className="set-modes" role="radiogroup" aria-label="扩展引擎推理设备">
                          {deviceChoices.map((d) => {
                            const isCuda = d.id.startsWith('cuda');
                            return (
                              <button
                                key={d.id}
                                type="button"
                                role="radio"
                                aria-checked={extDevice === d.id}
                                className={`set-mode ${extDevice === d.id ? 'on' : ''}`}
                                disabled={localEngineSaving || !extInstalled || (isCuda && !d.available)}
                                onClick={() => {
                                  if (extDevice !== d.id) applyExtConfig({ device: d.id });
                                }}
                              >
                                <span className="set-mode-icon"><Cpu size={20} /></span>
                                <span className="set-mode-txt">
                                  <b>{deviceTitle(d)}</b>
                                </span>
                                <span className={`set-radio ${extDevice === d.id ? 'on' : ''}`} aria-hidden="true" />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                  {localEngineError && (
                    <div className="set-note" style={{ color: 'var(--md-error)', padding: '10px 20px 14px', marginTop: 0 }}>
                      {localEngineError}
                    </div>
                  )}
                  {workerId && (
                    <EngineExtras
                      engineId={workerId}
                      info={activeExtInfo}
                      installed={extInstalled}
                      saving={localEngineSaving}
                      apply={applyExtConfig}
                    />
                  )}
                </>
              ) : (
                <>
                  {engines.length !== 1 && (
                  <div className="set-choice">
                    <div className="set-sub">
                      推理引擎 · 按你的硬件选择推理后端
                      <HelpTip
                        label="推理引擎：查看说明"
                        text="PyTorch 在有 NVIDIA 显卡（CUDA）时自动用独显加速，速度最快；OpenVINO 改用核显或 CPU，不占用独显——打游戏时推荐。OpenVINO 需要先下载一份转换好的模型（约 2.7 GB）；切换引擎会重新加载模型，需要十几秒。核显推理比独显慢约 4–5 倍。"
                      />
                    </div>
                    {engines.length === 0 ? (
                      <div className="set-empty">后端连接后读取可用的推理引擎</div>
                    ) : (
                      <div className="set-modes" role="radiogroup" aria-label="推理引擎">
                        {engines.map((e) => (
                          <button
                            key={e.id}
                            type="button"
                            role="radio"
                            aria-checked={inferEngine === e.id}
                            className={`set-mode ${inferEngine === e.id ? 'on' : ''}`}
                            disabled={engineSaving || !e.available}
                            onClick={() => {
                              if (inferEngine !== e.id) void setInferEngine(e.id);
                            }}
                          >
                            <span className="set-mode-icon">{e.id === 'torch' ? <Zap size={20} /> : <MemoryStick size={20} />}</span>
                            <span className="set-mode-txt">
                              <b>{e.label}</b>
                              <span>{e.available ? e.hint : e.reason}</span>
                            </span>
                            <span className={`set-radio ${inferEngine === e.id ? 'on' : ''}`} aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    )}
                    {needsOv && (
                      <div className="set-modes">
                        <button
                          type="button"
                          className="set-mode"
                          disabled={ovBusy}
                          onClick={() => void startOv()}
                        >
                          <span className="set-mode-icon">{ovBusy ? <Loader2 size={20} className="spin" /> : <CloudDownload size={20} />}</span>
                          <span className="set-mode-txt">
                            <b>{ovCancelling ? '正在取消…' : ovPaused ? '已暂停' : ovBusy ? `正在下载 ${Math.round(ovProg?.percent || 0)}%` : '下载 OpenVINO 模型（2.7 GB）'}</b>
                            <span>
                              {ovMsg || (ovBusy && ovProg
                                ? `${ovProg.file} · ${(ovProg.speed / 1048576).toFixed(1)} MB/s`
                                : '下载后即可用核显推理，把独显完整让给游戏')}
                            </span>
                          </span>
                        </button>
                        {ovBusy && (
                          <div className="set-row-ctl" style={{ justifyContent: 'flex-end', gap: 8 }}>
                            {ovPaused ? (
                              <>
                                <button className="cs-ghost sm" onClick={() => void cancelOv()}>
                                  <X size={15} />取消下载
                                </button>
                                <button className="cs-tonal sm" onClick={resumeOv}>
                                  <Play size={15} />继续
                                </button>
                              </>
                            ) : (
                              <>
                                <button className="cs-ghost sm" disabled={ovCancelling} onClick={() => void cancelOv()}>
                                  <X size={15} />取消下载
                                </button>
                                <button className="cs-ghost sm" disabled={ovCancelling} onClick={pauseOv}>
                                  <Pause size={15} />暂停
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  )}

                  {inferEngine === 'torch' && (
                    <div className="set-choice">
                      <div className="set-sub">
                        FP16 半精度 · 默认关闭
                        <HelpTip
                          label="FP16 半精度：查看说明"
                          text="0.5B 的小模型瓶颈在调度而非算力，实测开 FP16 反而慢约 7%，所以默认关闭；切换时需要重新加载模型（十几秒）。"
                        />
                      </div>
                      <div className="set-row">
                        <div className="set-row-txt">
                          <b>{torchFp16 ? 'FP16 已开启' : 'FP16 已关闭'}</b>
                          <span>开启后切换需要重新加载模型</span>
                        </div>
                        <div className="set-row-ctl">
                          <Switch
                            on={torchFp16}
                            disabled={engineSaving}
                            label="FP16 半精度"
                            onChange={(v) => void setTorchFp16(v)}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {inferEngine === 'torch' && envChoice}

                  {inferEngine === 'torch' && deviceChoices.length !== 1 && (
                    <div className="set-choice">
                      <div className="set-sub">
                        推理设备 · 有 NVIDIA 显卡（CUDA）时选 GPU，速度快得多
                        <HelpTip
                          label="推理设备：查看说明"
                          text="GPU 加速目前只支持 NVIDIA 显卡（CUDA）。AMD 与 Intel 显卡暂不支持 GPU 加速，将以 CPU 推理运行。"
                        />
                      </div>
                      {deviceChoices.length === 0 ? (
                        <div className="set-empty">后端连接后读取可用的推理设备</div>
                      ) : (
                        <div className="set-modes" role="radiogroup" aria-label="推理设备">
                          {deviceChoices.map((d) => {
                            const isCuda = d.id.startsWith('cuda');
                            return (
                              <button
                                key={d.id}
                                type="button"
                                role="radio"
                                aria-checked={resolvedDevicePref === d.id}
                                className={`set-mode ${resolvedDevicePref === d.id ? 'on' : ''}`}
                                disabled={deviceSaving || (isCuda && !d.available)}
                                onClick={() => {
                                  if (resolvedDevicePref !== d.id) void setDevicePref(d.id as DevicePref);
                                }}
                              >
                                <span className="set-mode-icon"><Cpu size={20} /></span>
                                <span className="set-mode-txt">
                                  <b>{deviceTitle(d)}</b>
                                  <span>{deviceDesc(d)}</span>
                                </span>
                                <span className={`set-radio ${resolvedDevicePref === d.id ? 'on' : ''}`} aria-hidden="true" />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {inferEngine === 'torch' && (
                    <div className="set-choice">
                      <div className="set-sub">
                        显存策略 · {activeDevice === 'cpu' ? '当前为 CPU 推理，显存策略不生效' : '在「响应速度」和「显存占用」之间取舍'}
                      </div>
                      <div className="set-modes" role="radiogroup" aria-label="显存策略">
                        {MODES.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            role="radio"
                            aria-checked={keepMode === m.id}
                            className={`set-mode ${keepMode === m.id ? 'on' : ''}`}
                            disabled={keepSaving || activeDevice === 'cpu'}
                            onClick={() => {
                              if (keepMode !== m.id) void setKeepMode(m.id);
                            }}
                          >
                            <span className="set-mode-icon"><m.icon size={20} /></span>
                            <span className="set-mode-txt">
                              <b>{m.title}</b>
                              <span>{m.desc}</span>
                            </span>
                            <span className={`set-radio ${keepMode === m.id ? 'on' : ''}`} aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {/* ---------- 云端服务 ---------- */}
        {tab === 'cloud' && (
          <>
            <div className="settings-lead">
              <span>可选 · 配置后可在合成页使用云端引擎与 AI 润色</span>
              <HelpTip
                label="云端服务：查看说明"
                text="填写 Key 后可在合成页把引擎切换到火山、百炼或 MiniMax。Key 只保存在本机，不会随音频或历史记录上传；费用由对应的云账号按量结算。"
              />
            </div>
            <CloudSettings />
          </>
        )}

        {/* ---------- 朗读词典 ---------- */}
        {tab === 'dictionary' && (
          <>
            <div className="settings-lead">
              <span>全局读音与替换 · 项目词条覆盖全局，全局覆盖声音级配置</span>
            </div>
            <DictionaryEditor entries={dictionary} onChange={setDictionary} />
          </>
        )}

        {/* ---------- 下载管理 ---------- */}
        {tab === 'diagnostics' && <DiagnosticsPage />}
        {tab === 'downloads' && <DownloadsPage />}

        {/* ---------- 详情 ---------- */}
        {tab === 'about' && <AboutPage />}
      </div>
    </div>
  );
}
