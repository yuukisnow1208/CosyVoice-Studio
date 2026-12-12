import { useEffect, useRef, useState } from 'react';
import {
  RefreshCw, CloudDownload, PackageCheck, CheckCircle2, Loader2, Cpu, HardDrive,
  ArrowUpCircle, FileArchive, Package,
} from 'lucide-react';
import { useStudio } from '../store';
import { checkArchiveName, type ArchiveCheck } from '../installGuard';
import { HelpTip } from './HelpTip';

type BackendStatus = {
  installed: boolean; dir: string; envKind: 'gpu' | 'cpu' | 'none'; envDir: string;
  gpuInstalled: boolean; cpuInstalled: boolean; cpuBundled: boolean; cpuDownloaded: boolean;
  gpuCompatible: boolean; cpuCompatible: boolean; autoLoad: boolean;
};

type UpdateInfo = {
  ok: boolean; message?: string;
  current?: string; latest?: string; file?: string; size?: number; notes?: string;
  updateAvailable?: boolean; staged?: boolean;
};

const fmtSize = (n: number): string => {
  if (!n) return '';
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB`;
  if (n >= 1048576) return `${Math.round(n / 1048576)} MB`;
  return `${Math.round(n / 1024)} KB`;
};

/**
 * 下载管理 — one page for everything the app can fetch: the GPU env archive,
 * the model weights (+ the OpenVINO IR drop) and new app releases. Environment
 * and model management used to live on the settings page; it moved here when
 * app updates joined the same family, so settings keeps only runtime knobs.
 */
export function DownloadsPage() {
  const {
    beginInstall, patchInstall, clearInstall, showDialog, reconnectBackend, setRestartHint,
  } = useStudio();

  // ---- software update -----------------------------------------------------
  const [upd, setUpd] = useState<UpdateInfo | null>(null);
  const [updBusy, setUpdBusy] = useState(false);

  const checkUpdate = async () => {
    setUpdBusy(true);
    try { setUpd(await window.studio?.updater?.check() ?? null); }
    finally { setUpdBusy(false); }
  };
  useEffect(() => { void checkUpdate(); }, []);

  // ---- env / model management (moved from the settings page) ---------------
  const [backendStatus, setBackendStatus] = useState<BackendStatus | null>(null);
  const [backendBusy, setBackendBusy] = useState(false);
  const [modelStatus, setModelStatus] = useState<{ found: boolean; dir: string } | null>(null);
  const [modelBusy, setModelBusy] = useState(false);
  const [ovStatus, setOvStatus] = useState<{ installed: boolean; dir?: string } | null>(null);

  useEffect(() => {
    void window.studio?.backend.status().then(setBackendStatus);
    void window.studio?.models.status().then(setModelStatus);
    void window.studio?.dl.status().then((s) => setOvStatus({ installed: !!s.ovInstalled, dir: s.ovDir }));
  }, []);

  // Download phases feed the same central install overlay the manual extract
  // path uses — one progress language for every big file this app fetches.
  useEffect(() => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl) return;
    b.dl.onProgress((p) => {
      const st = useStudio.getState();
      if (!st.installJob) return;
      if (p.phase === 'download' || p.phase === 'listing' || p.phase === 'verify') {
        const speed = p.speed > 0 ? ` · ${(p.speed / 1048576).toFixed(1)} MB/s` : '';
        st.patchInstall({ percent: Math.max(2, Math.round(p.percent)), stage: `下载中 ${Math.round(p.percent)}%${speed}` });
      }
    });
  }, []);

  // Main quits itself once the wizard is up; here we only surface a launch error.
  const openInstaller = async () => {
    const r = await window.studio?.updater?.install();
    if (!r?.ok) {
      showDialog({ tone: 'error', title: '无法启动安装程序', message: r?.message || '未知错误' });
    }
  };

  // The installer is a normal NSIS wizard now: the user clicks through it, and
  // runAfterFinish starts the new version. Ask first because confirming quits
  // this app before the wizard takes over.
  const promptInstall = () => {
    showDialog({
      tone: 'ok',
      title: `新版本 v${upd?.latest ?? ''} 已就绪`,
      message: '安装包已下载完成。点击「打开安装程序」后，本应用会先退出，请在安装向导中按提示完成安装；安装完成后会自动启动新版本。设置、已下载的模型与推理环境都会保留。',
      confirmLabel: '打开安装程序',
      cancelLabel: '稍后',
      onConfirm: () => void openInstaller(),
    });
  };

  const startUpdate = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl || updBusy) return;
    setUpdBusy(true);
    beginInstall({
      kind: 'app-update',
      title: '正在下载新版本',
      subtitle: upd?.file ? `${upd.file}${upd.size ? ` · ${fmtSize(upd.size)}` : ''} · 来自 ModelScope` : '正在获取安装包',
    });
    const r = await b.dl.start('app-update');
    clearInstall();
    setUpdBusy(false);
    if (!r.ok) {
      showDialog({ tone: 'error', title: '更新下载失败', message: r.message || '未知错误' });
      return;
    }
    setUpd((u) => (u ? { ...u, staged: true } : u));
    promptInstall();
  };

  // While the service is down, the status line above already says so; nothing
  // else to poll here — the block heads re-check after every install action.

  // Non-standard file names still install, but only after an explicit confirm.
  const confirmNonStandard = (check: ArchiveCheck): Promise<boolean> => new Promise((resolve) => {
    showDialog({
      tone: 'warn',
      title: '安装包名称不符合规范',
      message: `当前文件：${check.name}\n官方命名：${check.expected}\n\n该文件不像是本应用发布的安装包，继续安装可能失败或解压出错误的结构。仍要继续吗？`,
      confirmLabel: '仍要安装',
      cancelLabel: '取消',
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });

  const installEnv = async (kind: 'gpu' | 'cpu') => {
    const label = kind === 'gpu' ? 'GPU 推理环境' : 'CPU 推理环境';
    setBackendBusy(true);
    try {
      const pick = await window.studio?.backend.pickArchive(`选择 ${label}包`);
      if (!pick?.picked || !pick.path) return;
      const check = checkArchiveName(pick.path, kind === 'gpu' ? 'env-gpu' : 'env-cpu');
      if (!check.ok && !(await confirmNonStandard(check))) return;

      beginInstall({ kind: kind === 'gpu' ? 'env-gpu' : 'env-cpu', title: `正在安装 ${label}`, subtitle: check.name });
      const r = await window.studio?.backend.install(pick.path, kind);
      if (!r?.ok) {
        clearInstall();
        showDialog({ tone: 'error', title: `${label}安装失败`, message: r?.message || '未知错误' });
        return;
      }
      // No backend restart and no "建议重启" dialog: the new env activates on the
      // next app launch regardless, so booting the backend now is thrown-away
      // work. The banner above every page carries the one-click relaunch.
      clearInstall();
      const st = await window.studio?.backend.status();
      if (st) setBackendStatus(st);
      setRestartHint(`${label}已安装，重启应用后启用新环境。`);
    } finally {
      setBackendBusy(false);
    }
  };

  const uninstallEnv = async (kind: 'gpu' | 'cpu') => {
    const label = kind === 'gpu' ? 'GPU 推理环境' : 'CPU 推理环境';
    setBackendBusy(true);
    try {
      const r = await window.studio?.backend.uninstall(kind);
      const st = await window.studio?.backend.status();
      if (st) setBackendStatus(st);
      showDialog({ tone: 'ok', title: '已卸载', message: `${label}已移除。后端服务已停止，需要时可在本页重新下载或安装。` });
    } finally {
      setBackendBusy(false);
    }
  };

  const downloadEnvGpu = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl || backendBusy) return;
    setBackendBusy(true);
    beginInstall({ kind: 'env-gpu', title: '正在下载 GPU 推理环境', subtitle: 'CosyVoice_Env_GPU.7z · 约 2.3 GB · 来自 ModelScope' });
    const r = await b.dl.start('env-gpu');
    if (!r.ok) {
      clearInstall();
      setBackendBusy(false);
      showDialog({ tone: 'error', title: 'GPU 环境包下载失败', message: r.message || '未知错误' });
      return;
    }
    clearInstall();
    const st = await b.backend.status();
    if (st) setBackendStatus(st);
    setRestartHint('GPU 推理环境已安装，重启应用后启用新环境。');
    setBackendBusy(false);
  };

  const downloadEnvCpu = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl || backendBusy) return;
    setBackendBusy(true);
    beginInstall({ kind: 'env-cpu', title: '正在下载 CPU 推理环境', subtitle: 'CosyVoice_Env_CPU.7z · 约 210 MB · 来自 ModelScope' });
    const r = await b.dl.start('env-cpu');
    if (!r.ok) {
      clearInstall();
      setBackendBusy(false);
      showDialog({ tone: 'error', title: 'CPU 环境包下载失败', message: r.message || '未知错误' });
      return;
    }
    clearInstall();
    const st = await b.backend.status();
    if (st) setBackendStatus(st);
    setRestartHint('CPU 推理环境已安装，重启应用后启用新环境。');
    setBackendBusy(false);
  };

  const installModels = async () => {
    setModelBusy(true);
    try {
      const pick = await window.studio?.backend.pickArchive('选择模型包');
      if (!pick?.picked || !pick.path) return;
      const check = checkArchiveName(pick.path, 'models');
      if (!check.ok && !(await confirmNonStandard(check))) return;

      beginInstall({ kind: 'models', title: '正在安装模型包', subtitle: check.name });
      const r = await window.studio?.models.install(pick.path);
      if (!r?.ok) {
        clearInstall();
        showDialog({ tone: 'error', title: '模型包安装失败', message: r?.message || '未知错误' });
        return;
      }
      clearInstall();
      const st = await window.studio?.models.status();
      if (st) setModelStatus(st);
      setRestartHint('模型文件已更新，重启应用后加载新模型。');
    } finally {
      setModelBusy(false);
    }
  };

  const downloadOv = async () => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl || backendBusy) return;
    setBackendBusy(true);
    beginInstall({ kind: 'models', title: '正在下载 OpenVINO 模型', subtitle: 'Fun-CosyVoice3-0.5B-2512-ov · 约 2.7 GB · 来自 ModelScope' });
    const r = await b.dl.start('ov');
    if (!r.ok) {
      clearInstall();
      setBackendBusy(false);
      showDialog({ tone: 'error', title: 'OpenVINO 模型下载失败', message: r.message || '未知错误' });
      return;
    }
    patchInstall({ percent: 100, phase: 'starting', stage: '正在刷新引擎信息…' });
    // main restarts the backend on its own after the IR lands; just wait for it
    // so the availability list the settings page shows is already fresh.
    await reconnectBackend();
    clearInstall();
    const s = await b.dl.status();
    setOvStatus({ installed: !!s.ovInstalled, dir: s.ovDir });
    showDialog({
      tone: 'ok', title: '下载完成',
      message: 'OpenVINO 模型（IR 权重）已就绪，可在设置页把推理引擎切换为 OpenVINO。',
    });
    setBackendBusy(false);
  };

  // Removing the weights frees 5+ GB; main only deletes copies inside the app's
  // own data dir, so a dev checkout or bundled copy is refused there.
  const uninstallModels = async () => {
    setModelBusy(true);
    try {
      showDialog({
        tone: 'warn', title: '卸载语音模型',
        message: `将删除 ${modelStatus?.dir || '模型目录'} 下的全部权重文件（约 5.4 GB 起）。卸载后无法合成，需要重新下载。确定卸载吗？`,
        confirmLabel: '卸载',
        cancelLabel: '取消',
        onConfirm: () => { void (async () => {
          const r = await window.studio?.models.uninstall();
          const st = await window.studio?.models.status();
          if (st) setModelStatus(st);
          showDialog({
            tone: r?.ok ? 'ok' : 'error',
            title: r?.ok ? '已卸载' : '无法卸载',
            message: r?.message || '未知错误',
          });
        })(); },
      });
    } finally {
      setModelBusy(false);
    }
  };

  const uninstallOv = async () => {
    setBackendBusy(true);
    try {
      const r = await window.studio?.dl.uninstallOv();
      const s = await window.studio?.dl.status();
      if (s) setOvStatus({ installed: !!s.ovInstalled, dir: s.ovDir });
      showDialog({
        tone: r?.ok ? 'ok' : 'error',
        title: r?.ok ? '已卸载' : '无法卸载',
        message: r?.message || '未知错误',
      });
    } finally {
      setBackendBusy(false);
    }
  };

  // auto-refresh backend status when a dl job lands (extract reconnects it)
  const lastPhase = useRef('');
  useEffect(() => {
    const b = typeof window !== 'undefined' ? window.studio : undefined;
    if (!b?.dl) return;
    b.dl.onProgress((p) => {
      if (p.phase === lastPhase.current) return;
      if (p.phase === 'done' || p.phase === 'error') {
        lastPhase.current = p.phase;
        void window.studio?.backend.status().then(setBackendStatus);
        void window.studio?.models.status().then(setModelStatus);
      }
    });
  }, []);

  return (
    <div className="settings-wrap dl-page">
      <div className="cs-page-head">
        <h1 className="cs-h1">
          下载管理
          <HelpTip
            label="下载管理：查看说明"
            text="应用会从网上获取的东西都在这里：软件新版本、CPU / GPU 推理环境、模型权重与 OpenVINO 模型。全部来自 ModelScope，国内直连、支持断点续传。"
          />
        </h1>
      </div>

      {/* ---------- 1. 软件更新 ---------- */}
      <div className="dl-grid">
        <div className="dl-col">
      <div className="set-block dl-update">
        <div className="set-block-head">
          <span className="set-block-icon"><ArrowUpCircle size={20} /></span>
          <div>
            <b>软件更新</b>
            <span>{upd?.current ? `当前版本 v${upd.current}` : '检查中…'}</span>
          </div>
          {updBusy && <Loader2 size={18} className="spin" style={{ marginLeft: 'auto' }} />}
        </div>
        <div className="set-card">
          {!window.studio?.updater ? (
            <div className="set-row">
              <div className="set-row-txt">
                <b>浏览器预览</b>
                <span>更新检测需要应用运行环境。</span>
              </div>
            </div>
          ) : upd?.ok && upd.updateAvailable ? (
            <>
              <div className="set-row">
                <div className="set-row-txt">
                  <b>发现新版本 v{upd.latest}</b>
                  <span>
                    当前 v{upd.current}
                    {upd.size ? ` · 安装包 ${fmtSize(upd.size)}` : ''}
                  </span>
                </div>
                <div className="set-row-ctl">
                  {upd.staged ? (
                    <button className="cs-tonal sm" disabled={updBusy} onClick={promptInstall}>
                      <PackageCheck size={18} />打开安装程序
                    </button>
                  ) : (
                    <button className="cs-tonal sm" disabled={updBusy} onClick={() => void startUpdate()}>
                      <CloudDownload size={18} />下载并安装
                    </button>
                  )}
                </div>
              </div>
              {upd.notes && (
                <div className="set-row"><span className="set-note" style={{ marginTop: 0 }}>{upd.notes}</span></div>
              )}
              <div className="set-row">
                <span className="set-note" style={{ marginTop: 0 }}>
                  {upd.staged
                    ? '安装包已下载。打开安装程序后本应用会退出，安装完成后自动启动新版本；设置、已下载的模型与推理环境均保留。'
                    : '下载完成后会打开常规安装向导，由你手动完成安装；安装完成后自动启动新版本，设置、已下载的模型与推理环境均保留。'}
                </span>
              </div>
            </>
          ) : upd?.ok ? (
            <div className="set-row">
              <div className="set-row-txt">
                <b><CheckCircle2 size={16} style={{ verticalAlign: -2, marginRight: 6 }} />已是最新版本</b>
                <span>当前 v{upd.current} · 最新 v{upd.latest}</span>
              </div>
              <div className="set-row-ctl">
                <button className="cs-ghost sm" disabled={updBusy} onClick={() => void checkUpdate()}>
                  <RefreshCw size={16} />重新检查
                </button>
              </div>
            </div>
          ) : (
            <div className="set-row">
              <div className="set-row-txt">
                <b>检查更新失败</b>
                <span>{upd?.message || '无法连接 ModelScope'}</span>
              </div>
              <div className="set-row-ctl">
                <button className="cs-ghost sm" disabled={updBusy} onClick={() => void checkUpdate()}>
                  <RefreshCw size={16} />重试
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ---------- 2. 推理环境 ---------- */}
        </div>
        <div className="dl-col">
      <div className="set-block dl-env">
        <div className="set-block-head">
          <span className="set-block-icon"><Cpu size={20} /></span>
          <div>
            <b>推理环境</b>
            <span>{backendStatus ? (backendStatus.installed
              ? (backendStatus.envKind === 'gpu' ? 'GPU 加速已启用' : 'CPU 环境') + ' · ' + backendStatus.envDir
              : '尚未安装推理环境，请在下方安装') : '检测中…'}</span>
          </div>
          {backendBusy && <Loader2 size={18} className="spin" style={{ marginLeft: 'auto' }} />}
        </div>
        <div className="set-card">
          <div className="st-env-grid">
            <div className="st-env-card">
              <div className="st-env-head">
                <b>GPU 推理环境</b>
                <span className={`st-env-badge ${backendStatus?.gpuInstalled ? 'ok' : ''}`}>{backendStatus?.gpuInstalled ? '已安装' : '未安装'}</span>
              </div>
              <p>CosyVoice_Env_GPU.7z · 约 2.3 GB · 含 CUDA 加速（需 N 卡）与完整 OpenVINO</p>
              {backendStatus && !backendStatus.gpuCompatible && (
                <p className="st-test fail">推理环境与新版应用不兼容，请重新安装环境包</p>
              )}
              {backendStatus?.gpuInstalled ? (
                <button className="cs-ghost sm" disabled={backendBusy}
                  onClick={() => void uninstallEnv('gpu')}>
                  卸载
                </button>
              ) : (
                <div className="st-env-btns">
                  <button className="cs-tonal sm" disabled={backendBusy}
                    onClick={() => void downloadEnvGpu()}>
                    <CloudDownload size={18} />在线下载
                  </button>
                  <button className="cs-ghost sm" disabled={backendBusy}
                    onClick={() => void installEnv('gpu')}>
                    选择环境包并安装
                  </button>
                </div>
              )}
            </div>
            <div className="st-env-card">
              <div className="st-env-head">
                <b>CPU 推理环境</b>
                <span className={`st-env-badge ${backendStatus?.cpuInstalled ? 'ok' : ''}`}>
                  {backendStatus?.cpuDownloaded ? '已安装'
                    : backendStatus?.cpuBundled ? '已内置'
                    : backendStatus?.cpuInstalled ? '已安装' : '未安装'}
                </span>
              </div>
              <p>{backendStatus?.cpuBundled && !backendStatus?.cpuDownloaded
                ? '随旧版安装包内置，无需下载 · 0.3.62 起改为在线下载，可随时卸载'
                : 'CosyVoice_Env_CPU.7z · 约 210 MB · 无显卡也能跑，速度约为实时的 1/3'}</p>
              {backendStatus && !backendStatus.cpuCompatible && (
                <p className="st-test fail">
                  检测到旧版 CPU 环境，与应用不兼容，请重新下载环境包
                </p>
              )}
              {backendStatus?.cpuDownloaded ? (
                <button className="cs-ghost sm" disabled={backendBusy}
                  onClick={() => void uninstallEnv('cpu')}>
                  卸载
                </button>
              ) : (
                <div className="st-env-btns">
                  <button className="cs-tonal sm" disabled={backendBusy}
                    onClick={() => void downloadEnvCpu()}>
                    <CloudDownload size={18} />在线下载
                  </button>
                  <button className="cs-ghost sm" disabled={backendBusy}
                    onClick={() => void installEnv('cpu')}>
                    选择环境包并安装
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ---------- 3. 模型文件 ---------- */}
      <div className="set-block dl-models">
        <div className="set-block-head">
          <span className="set-block-icon"><Package size={20} /></span>
          <div>
            <b>模型文件</b>
            <span>{modelStatus === null ? '检测中…' : '语音权重与 OpenVINO 模型的状态在下方逐项显示'}</span>
          </div>
          {modelBusy && <Loader2 size={18} className="spin" style={{ marginLeft: 'auto' }} />}
        </div>
        <div className="set-card">
          <div className="set-row">
            <div className="set-row-txt">
              <b><FileArchive size={16} style={{ verticalAlign: -2, marginRight: 6 }} />语音模型权重</b>
              <span>{modelStatus?.found
                ? `已就绪 · ${modelStatus.dir}`
                : '精简约 5.4 GB / 完整约 9.1 GB · 支持断点续传'}</span>
            </div>
            <div className="set-row-ctl">
              {modelStatus?.found ? (
                <>
                  <span className="st-env-badge ok">已安装</span>
                  <button className="cs-ghost sm" disabled={modelBusy} onClick={() => void uninstallModels()}>
                    卸载
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="cs-tonal sm"
                    onClick={() => window.dispatchEvent(new Event('cosy:setup'))}
                  >
                    <CloudDownload size={18} />在线下载
                  </button>
                  <button className="cs-tonal sm" disabled={modelBusy} onClick={() => void installModels()}>
                    <PackageCheck size={18} />选择模型包并安装
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="set-row">
            <div className="set-row-txt">
              <b><HardDrive size={16} style={{ verticalAlign: -2, marginRight: 6 }} />OpenVINO 模型（核显 / NPU 推理用）</b>
              <span>{ovStatus
                ? (ovStatus.installed ? `已就绪 · ${ovStatus.dir}` : '未下载 · 约 2.7 GB · 下载后可在设置页切换 OpenVINO 引擎')
                : '检测中…'}</span>
            </div>
            <div className="set-row-ctl">
              {ovStatus?.installed ? (
                <>
                  <span className="st-env-badge ok">已安装</span>
                  <button className="cs-ghost sm" disabled={backendBusy} onClick={() => void uninstallOv()}>
                    卸载
                  </button>
                </>
              ) : ovStatus ? (
                <button className="cs-tonal sm" disabled={backendBusy} onClick={() => void downloadOv()}>
                  <CloudDownload size={18} />在线下载
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
        </div>
      </div>
    </div>
  );
}
