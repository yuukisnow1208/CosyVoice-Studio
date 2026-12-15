import { useEffect, useState } from 'react';
import {
  Loader2, HardDrive, Timer, Zap, MemoryStick, Cpu, Gauge, MonitorCog, Server,
  CloudDownload, AppWindow, Languages, Cloud, Info,
} from 'lucide-react';
import * as api from '../api';
import { useStudio } from '../store';
import { Switch } from './Switch';
import type { KeepMode, DevicePref } from '../api';
import { HelpTip } from './HelpTip';
import { CloudSettings } from './CloudSettings';
import { AboutPage } from './AboutPage';
import { PillTabs } from './PillTabs';
import type { PillTabItem } from './PillTabs';

const MODES: { id: KeepMode; title: string; desc: string; icon: typeof Zap }[] = [
  { id: 'always', title: '常驻显存', desc: '模型始终加载在显存中，响应最快（约 9 GB 显存）', icon: Zap },
  { id: 'idle', title: '闲置 5 分钟后卸载', desc: '使用后保留 5 分钟，之后自动释放显存，再次合成需短暂上载', icon: Timer },
  { id: 'on_use', title: '随用随加载', desc: '每次合成前上载、用完立即释放显存，空闲时占用最低', icon: HardDrive },
];

type SettingTab = 'service' | 'perf' | 'lang' | 'window' | 'machine' | 'cloud' | 'about';

const SETTING_TABS: PillTabItem<SettingTab>[] = [
  { id: 'service', title: '推理服务', icon: Server },
  { id: 'perf', title: '推理性能', icon: Gauge },
  { id: 'lang', title: '界面语言', icon: Languages },
  { id: 'window', title: '窗口与关闭', icon: AppWindow },
  { id: 'machine', title: '本机环境', icon: MonitorCog },
  { id: 'cloud', title: '云端服务', icon: Cloud },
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
    reconnectBackend, lang, setLang,
  } = useStudio();
  const [tab, setTab] = useState<SettingTab>('service');
  const [backendStatus, setBackendStatus] = useState<{ autoLoad: boolean } | null>(null);
  const [backendMsg, setBackendMsg] = useState('');
  const [diag, setDiag] = useState<BackendDiag | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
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
  const [ovProg, setOvProg] = useState<import('../types').DlProgress | null>(null);
  const [ovMsg, setOvMsg] = useState('');
  useEffect(() => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl) return;
    b.dl.onProgress((p) => { if (p.job === 'ov') setOvProg(p); });
  }, []);
  const startOv = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl || ovBusy) return;
    setOvBusy(true);
    setOvMsg('');
    const r = await b.dl.start('ov');
    setOvBusy(false);
    if (!r.ok) setOvMsg(r.message || '下载失败');
    else {
      setOvProg(null);
      await refreshResidency();
    }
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
              text="后端状态、推理性能与环境信息都在这里。绝大多数选项保持默认即可；后端连不上时看第一个子页「推理服务」。"
            />
          </h1>
        </div>
        <PillTabs tabs={SETTING_TABS} active={tab} onChange={setTab} ariaLabel="设置" />
      </div>

      <div className="settings-body" role="tabpanel" key={tab}>
        {/* ---------- 推理服务 ---------- */}
        {tab === 'service' && (
          <>
            <div className="settings-lead">
              <span>{serverOnline ? '后端已连接，可以正常合成' : booting ? '正在启动，通常需要 15–60 秒' : '后端没有运行'}</span>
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
                  <b>打开软件时自动加载模型</b>
                  <span>{(backendStatus?.autoLoad ?? true) ? '启动后自动加载上次使用的模型' : '启动更快，需要在右上角手动选择模型'}</span>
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
              {backendMsg && <div className="st-diag-meta" style={{ padding: '0 20px 16px' }}>{backendMsg}</div>}
            </div>
          </>
        )}

        {/* ---------- 推理性能 ---------- */}
        {tab === 'perf' && (
          <>
            <div className="settings-lead">
              <span>
                当前生效：{
                  inferEngine === 'torch'
                    ? (activeDevice === 'cuda' ? `${gpuLabel} ${activeDevice}` : 'CPU')
                    : (engines.find((e) => e.id === inferEngine)?.label ?? inferEngine)
                } · {inferEngine !== 'torch' ? 'OpenVINO 图常驻内存' : resident === 'cuda' ? '模型常驻显存' : '模型已释放'}
              </span>
              {(deviceSaving || keepSaving || engineSaving) && <Loader2 size={18} className="spin" style={{ marginLeft: 'auto' }} />}
            </div>
            <div className="set-card">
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
                        <b>{ovBusy ? `正在下载 ${Math.round(ovProg?.percent || 0)}%` : '下载 OpenVINO 模型（2.7 GB）'}</b>
                        <span>
                          {ovMsg || (ovBusy && ovProg
                            ? `${ovProg.file} · ${(ovProg.speed / 1048576).toFixed(1)} MB/s`
                            : '下载后即可用核显推理，把独显完整让给游戏')}
                        </span>
                      </span>
                    </button>
                  </div>
                )}
              </div>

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

              <div className="set-choice">
                <div className="set-sub">
                  推理设备 · 有 NVIDIA 显卡（CUDA）时选 GPU，速度快得多
                  <HelpTip
                    label="推理设备：查看说明"
                    text={inferEngine !== 'torch'
                      ? 'OpenVINO 引擎自己管理设备（核显 / NPU / CPU），这里的选项不生效。'
                      : 'GPU 加速目前只支持 NVIDIA 显卡（CUDA）。AMD 与 Intel 显卡暂不支持 GPU 加速，将以 CPU 推理运行。'}
                  />
                </div>
                {devices.length === 0 ? (
                  <div className="set-empty">后端连接后读取可用的推理设备</div>
                ) : (
                  <div className="set-modes" role="radiogroup" aria-label="推理设备">
                    {devices.map((d) => {
                      const isCuda = d.id.startsWith('cuda');
                      return (
                        <button
                          key={d.id}
                          type="button"
                          role="radio"
                          aria-checked={devicePref === d.id}
                          className={`set-mode ${devicePref === d.id ? 'on' : ''}`}
                          disabled={deviceSaving || inferEngine !== 'torch' || (isCuda && !d.available)}
                          onClick={() => {
                            if (devicePref !== d.id) void setDevicePref(d.id as DevicePref);
                          }}
                        >
                          <span className="set-mode-icon"><Cpu size={20} /></span>
                          <span className="set-mode-txt">
                            <b>{deviceTitle(d)}</b>
                            <span>{deviceDesc(d)}</span>
                          </span>
                          <span className={`set-radio ${devicePref === d.id ? 'on' : ''}`} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="set-choice">
                <div className="set-sub">
                  显存策略 · {inferEngine !== 'torch' ? 'OpenVINO 引擎不使用显存，此项不生效' : activeDevice === 'cpu' ? '当前为 CPU 推理，显存策略不生效' : '在「响应速度」和「显存占用」之间取舍'}
                </div>
                <div className="set-modes" role="radiogroup" aria-label="显存策略">
                  {MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={keepMode === m.id}
                      className={`set-mode ${keepMode === m.id ? 'on' : ''}`}
                      disabled={keepSaving || inferEngine !== 'torch' || activeDevice === 'cpu'}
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
            </div>
          </>
        )}

        {/* ---------- 界面语言 ---------- */}
        {tab === 'lang' && (
          <>
            <div className="settings-lead">
              <span>默认简体中文；开启后切换为 English，立即生效</span>
            </div>
            <div className="set-card">
              <div className="set-row">
                <div className="set-row-txt">
                  <b>使用英文界面（English）</b>
                  <span>{lang === 'en' ? '当前界面：English' : '当前界面：简体中文'}</span>
                </div>
                <div className="set-row-ctl">
                  <Switch
                    on={lang === 'en'}
                    label="使用英文界面"
                    onChange={(v) => setLang(v ? 'en' : 'zh')}
                  />
                </div>
              </div>
            </div>
          </>
        )}

        {/* ---------- 窗口与关闭 ---------- */}
        {tab === 'window' && (
          <>
            <div className="settings-lead">
              <span>选择点击主窗口关闭按钮时的行为，最小化后可随时从系统托盘恢复</span>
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
          </>
        )}

        {/* ---------- 本机环境 ---------- */}
        {tab === 'machine' && (
          <>
            <div className="settings-lead">
              <span>自动嗅探硬件与运行时信息。排查问题、向别人描述故障时，可以对照这里的版本号。</span>
              <HelpTip
                label="本机环境：查看说明"
                text="自动嗅探硬件与运行时信息。排查问题、向别人描述故障时，可以对照这里的版本号。"
              />
            </div>
            <div className="set-card">
              <div className="sys-grid">
                <SysRow
                  label="后端服务"
                  value={serverOnline ? 'FastAPI 已连接' : booting ? `启动中${bootSecs ? ` ${bootSecs}s` : '…'}` : '未连接'}
                  dot={serverOnline ? 'ok' : booting ? 'warn' : 'bad'}
                />
                <SysRow label="推理模型" value={`${modelLabel(health?.model)}${health?.model_version?.includes('2512') ? ' · 2512 版' : ''}`} />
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

        {/* ---------- 详情 ---------- */}
        {tab === 'about' && <AboutPage />}
      </div>
    </div>
  );
}
