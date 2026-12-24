import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowUpCircle, AudioWaveform, BookOpen, Check, CheckCircle2, CloudDownload, Copy, Cpu,
  Database, ExternalLink, FolderOpen, FileText, Loader2, PackageCheck, RefreshCw, UserRound,
} from 'lucide-react';
import { useStudio } from '../store';
import { baseUrl } from '../api';
import { confirmDownload, runResumable } from '../downloadSession';
import { HelpTip } from './HelpTip';
import type { AppInfo } from '../types';
import { useShallow } from 'zustand/react/shallow';

const GITHUB = 'https://github.com/yuukisnow1208';
const LICENSE = 'https://www.apache.org/licenses/LICENSE-2.0';
const COSYVOICE = 'https://github.com/FunAudioLLM/CosyVoice';
const INDEXTTS = 'https://github.com/index-tts/index-tts';
const GSV = 'https://github.com/RVC-Boss/GPT-SoVITS';
const VOXCPM = 'https://github.com/OpenBMB/VoxCPM';
const ELECTRON = 'https://www.electronjs.org';
const REACT = 'https://react.dev';
const MCU = 'https://github.com/material-foundation/material-color-utilities';
const LUCIDE = 'https://lucide.dev';
const ZUSTAND = 'https://github.com/pmndrs/zustand';

const modelLabel = (id: string | undefined): string => {
  if (!id) return '未加载';
  if (id === 'llm.rl.pt') return 'CosyVoice3 · RL';
  if (id === 'llm.pt') return 'CosyVoice3 · Base';
  return id;
};

const platformLabel = (p: string): string => ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[p] || p);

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

/** The page must render in a plain browser too (preview / smoke tests), where
 *  there is no main process to ask. Everything derived from the UA is marked
 *  as approximate by simply leaving the Electron-only fields empty. */
function browserInfo(): AppInfo {
  const ua = navigator.userAgent;
  const pick = (re: RegExp) => ua.match(re)?.[1] || '';
  return {
    name: 'Voice Desktop',
    version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0',
    packaged: false,
    electron: pick(/Electron\/([\d.]+)/),
    chrome: pick(/Chrome\/([\d.]+)/),
    node: '',
    v8: '',
    platform: '',
    arch: '',
    osVersion: '',
    userData: '',
    logs: '',
    exec: '',
  };
}

type RowProps = {
  label: string;
  value: ReactNode;
  mono?: boolean;
  actions?: ReactNode;
};

function Row({ label, value, mono, actions }: RowProps) {
  return (
    <div className="about-row">
      <span className="about-k">{label}</span>
      <span className={`about-v${mono ? ' mono' : ''}`}>{value}</span>
      <span className="about-act">{actions}</span>
    </div>
  );
}

export function AboutPage() {
  const {
    health, serverOnline, serviceConfig,
    beginInstall, clearInstall, showDialog, installJob,
  } = useStudio(useShallow((s) => ({ health: s.health, serverOnline: s.serverOnline, serviceConfig: s.serviceConfig, beginInstall: s.beginInstall, clearInstall: s.clearInstall, showDialog: s.showDialog, installJob: s.installJob })));
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [logPath, setLogPath] = useState('');
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState('');
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const jobActive = !!installJob && installJob.phase !== 'done' && installJob.phase !== 'error';
  const [upd, setUpd] = useState<UpdateInfo | null>(null);
  const [updBusy, setUpdBusy] = useState(false);

  const checkUpdate = async () => {
    setUpdBusy(true);
    try { setUpd(await window.studio?.updater?.check() ?? null); }
    finally { setUpdBusy(false); }
  };

  useEffect(() => { void checkUpdate(); }, []);

  const openInstaller = async () => {
    const r = await window.studio?.updater?.install();
    if (!r?.ok) {
      showDialog({ tone: 'error', title: '无法启动安装程序', message: r?.message || '未知错误' });
    }
  };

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
    if (!b?.dl || updBusy || jobActive) return;
    const ok = await confirmDownload({
      title: '下载软件更新',
      message: `将从 ModelScope 下载 v${upd?.latest ?? ''} 安装包${upd?.size ? `（${fmtSize(upd.size)}）` : ''}。下载过程中可暂停或取消，取消会自动删除临时文件。确定开始吗？`,
    });
    if (!ok) return;
    setUpdBusy(true);
    beginInstall({
      kind: 'app-update',
      title: '正在下载新版本',
      subtitle: upd?.file ? `${upd.file}${upd.size ? ` · ${fmtSize(upd.size)}` : ''} · 来自 ModelScope` : '正在获取安装包',
      canPause: true,
      canCancel: true,
    });
    const r = await runResumable(() => b.dl.start('app-update'));
    clearInstall();
    setUpdBusy(false);
    if (!r.ok) {
      if (r.message === '已取消') return;
      showDialog({ tone: 'error', title: '更新下载失败', message: r.message || '未知错误' });
      return;
    }
    setUpd((u) => (u ? { ...u, staged: true } : u));
    promptInstall();
  };

  useEffect(() => {
    const bridge = window.studio;
    if (!bridge?.app?.info) { setInfo(browserInfo()); return; }
    void bridge.app.info().then(setInfo).catch(() => setInfo(browserInfo()));
    void bridge.backend?.diagnostics().then((d) => setLogPath(d.logPath)).catch(() => {});
  }, []);

  const say = (text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(''), 2600);
  };

  const copy = async (text: string, what: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      say(`已复制${what}`);
      setTimeout(() => setCopied(''), 1600);
    } catch {
      say('复制失败，请手动选择文本');
    }
  };

  const openFolder = async (which: 'userData' | 'logs' | 'install' | 'audio', name: string) => {
    const r = await window.studio?.app?.openFolder(which);
    if (!r) { say('浏览器预览里打不开目录，请用桌面版'); return; }
    if (!r.ok) say(r.message || `打不开${name}`);
  };

  const openLink = async (url: string) => {
    const r = window.studio?.app?.openExternal
      ? await window.studio.app.openExternal(url)
      : (window.open(url, '_blank', 'noopener'), { ok: true });
    if (!r.ok) say(r.message || '打不开这个链接');
  };

  const installDir = useMemo(() => info?.exec.replace(/[\\/][^\\/]+$/, '') || '', [info]);
  // The bridge base is always loopback (the renderer talks to its own server).
  // What the page *shows* is the address another device would use: once the
  // user opens LAN listening the server binds 0.0.0.0, so publish its LAN URL
  // instead of telling every phone on the network to call 127.0.0.1.
  const lanMode = serviceConfig?.listen === 'lan';
  const serviceUrl = (lanMode && serviceConfig?.urls.lan) || baseUrl();
  const servicePort = serviceConfig?.port || Number(serviceUrl.split(':').pop()) || 51701;

  const audioDir = useMemo(() => (info?.userData ? `${info.userData}\\audio` : ''), [info]);
  const mode = info
    ? (info.packaged ? '安装版' : info.electron ? '源码运行' : '浏览器预览')
    : '读取中…';
  const channel = 'Beta';

  const copyBtn = (text: string, what: string) => (
    <button className="about-link" onClick={() => void copy(text, what)} title={`复制${what}`}>
      {copied === what ? <Check size={14} /> : <Copy size={14} />}
      {copied === what ? '已复制' : '复制'}
    </button>
  );

  return (
    <div className="cs-page about-page">
      <header className="about-hero">
        <span className="about-mark" aria-hidden="true"><AudioWaveform size={32} /></span>
        <div className="about-copy">
          <h1 className="about-title">
            Voice Desktop
            <span className="about-ver">v{info?.version || __APP_VERSION__} · {channel}</span>
          </h1>
          <p className="about-desc">
            多模型语音工作台：本地与云端语音模型统一接入，浏览音色、合成、克隆与回放。
            推理、克隆与音频可全部在本机完成，也可按需使用云端服务。
          </p>
          <div className="about-tags">
            <span className="about-tag">本地推理</span>
            <span className="about-tag">Apache-2.0</span>
            <span className="about-tag">Windows x64</span>
            <span className="about-tag">{mode}</span>
          </div>
          <div className="about-live">
            <span className={`about-dot ${serverOnline ? 'ok' : 'bad'}`} aria-hidden="true" />
            {serverOnline ? '后端已连接' : '后端未连接'}
            <span className="about-sep">·</span>
            推理模型 {modelLabel(health?.model)}{health?.model_version?.includes('2512') ? ' · 2512 版' : ''}
            {health?.device && <><span className="about-sep">·</span>{health.device}</>}
          </div>
        </div>
        <div className="about-update">
          <div className="about-update-head">
            <span className="about-update-icon"><ArrowUpCircle size={18} /></span>
            <div className="about-update-title">
              <b>软件更新</b>
              <span>当前版本 v{info?.version || __APP_VERSION__}</span>
            </div>
            <button
              className="about-link"
              onClick={() => void checkUpdate()}
              disabled={updBusy || !window.studio?.updater}
            >
              {updBusy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              检查更新
            </button>
          </div>
          {!window.studio?.updater ? (
            <p className="about-update-note">浏览器预览模式无法检查更新，请在桌面版中使用。</p>
          ) : !upd && updBusy ? (
            <p className="about-update-note"><Loader2 size={14} className="spin" />正在检查更新…</p>
          ) : upd?.ok && upd.updateAvailable ? (
            <div className="about-update-body">
              <div className="about-update-line">
                <PackageCheck size={16} />
                <b>发现新版本 v{upd.latest}</b>
                {!!upd.size && <span className="about-mini">{fmtSize(upd.size)}</span>}
              </div>
              {!!upd.notes && <p className="about-update-notes">{upd.notes}</p>}
              <button
                className="about-update-btn"
                onClick={() => (upd.staged ? promptInstall() : void startUpdate())}
                disabled={updBusy || jobActive}
              >
                {upd.staged ? <CheckCircle2 size={16} /> : <CloudDownload size={16} />}
                {upd.staged ? '打开安装程序' : updBusy || jobActive ? '正在下载…' : '下载并安装'}
              </button>
            </div>
          ) : upd?.ok ? (
            <p className="about-update-note"><CheckCircle2 size={14} />已是最新版本</p>
          ) : (
            <div className="about-update-body">
              <p className="about-update-note">
                检查更新失败{upd?.message ? `：${upd.message}` : ''}
              </p>
              <button className="about-link" onClick={() => void checkUpdate()} disabled={updBusy}>
                <RefreshCw size={14} />重试
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="about-grid">
        <div className="about-col">
        <section className="about-card">
          <div className="about-card-head">
            <span className="about-card-icon"><Cpu size={18} /></span>
            <b>版本与运行时</b>
            <HelpTip
              label="版本与运行时：查看说明"
              text="Python / PyTorch / CUDA 等推理环境版本在「设置 → Studio设置」里单独列出。"
            />
          </div>
          <div className="about-rows">
            <Row label="应用版本" value={`${info?.version || '—'} · ${channel}`} />
            <Row label="运行方式" value={mode} />
            {info?.electron && <Row label="Electron" value={info.electron} mono />}
            {info?.chrome && <Row label="Chromium" value={info.chrome} mono />}
            {info?.node && <Row label="Node" value={info.node} mono />}
            {!!(info?.platform || info?.osVersion) && (
              <Row
                label="系统"
                value={[info.osVersion ? `${platformLabel(info.platform)} ${info.osVersion}` : platformLabel(info.platform), info.arch]
                  .filter(Boolean).join(' · ')}
              />
            )}
            {installDir && (
              <Row
                label="安装目录"
                value={installDir}
                mono
                actions={(
                  <button className="about-link" onClick={() => void openFolder('install', '安装目录')}>
                    <FolderOpen size={14} />打开
                  </button>
                )}
              />
            )}
          </div>
        </section>

        <section className="about-card">
          <div className="about-card-head">
            <span className="about-card-icon"><Database size={18} /></span>
            <b>数据与本机服务</b>
            <HelpTip
              label="数据与本机服务：查看说明"
              text={`开启局域网监听后，同一网络下的设备可用上面的服务地址访问，本机始终可用 http://127.0.0.1:${servicePort}。删除用户数据目录会同时清掉自定义音色与合成历史；音频缓存可以在设置页单独清理。`}
            />
          </div>
          <div className="about-rows">
            <Row
              label="服务地址"
              value={(
                <>
                  {serviceUrl}
                  {lanMode && <span className="about-mini">局域网</span>}
                </>
              )}
              mono
              actions={(
                <>
                  {copyBtn(serviceUrl, '服务地址')}
                  <button className="about-link" onClick={() => void openLink(`${serviceUrl}/docs`)}>
                    <ExternalLink size={14} />文档
                  </button>
                </>
              )}
            />
            {info?.userData && (
              <Row
                label="用户数据"
                value={info.userData}
                mono
                actions={(
                  <button className="about-link" onClick={() => void openFolder('userData', '用户数据目录')}>
                    <FolderOpen size={14} />打开
                  </button>
                )}
              />
            )}
            {audioDir && (
              <Row
                label="音频缓存"
                value={audioDir}
                mono
                actions={(
                  <button className="about-link" onClick={() => void openFolder('audio', '音频缓存')}>
                    <FolderOpen size={14} />打开
                  </button>
                )}
              />
            )}
            {info?.logs && (
              <Row
                label="日志目录"
                value={info.logs}
                mono
                actions={(
                  <button className="about-link" onClick={() => void openFolder('logs', '日志目录')}>
                    <FolderOpen size={14} />打开
                  </button>
                )}
              />
            )}
            {logPath && (
              <Row
                label="后端日志"
                value={logPath}
                mono
                actions={(
                  <button className="about-link" onClick={() => void window.studio?.backend.openLog()}>
                    <FileText size={14} />打开
                  </button>
                )}
              />
            )}
          </div>
          {lanMode && (
            <p className="about-note">{`局域网设备用上面的地址访问；本机始终可用 http://127.0.0.1:${servicePort}`}</p>
          )}
        </section>
        </div>

        <div className="about-col">
        <section className="about-card">
          <div className="about-card-head">
            <span className="about-card-icon"><UserRound size={18} /></span>
            <b>开发者与反馈</b>
            <HelpTip
              label="开发者与反馈：查看说明"
              text="应用按 Apache-2.0 发布；各本地模型的上游代码与模型权重另有其许可，见「开源致谢」。提交反馈时请带上「设置 → Studio设置」里的版本信息。"
            />
          </div>
          <div className="about-rows">
            <Row label="开发者" value="Yuukisnow" />
            <Row
              label="GitHub"
              value="github.com/yuukisnow1208"
              mono
              actions={(
                <button className="about-link" onClick={() => void openLink(GITHUB)}>
                  <ExternalLink size={14} />打开
                </button>
              )}
            />
            <Row label="问题反馈" value="在 GitHub 上 @yuukisnow1208 提交 Issue" />
            <Row label="版权" value="© 2026 Yuukisnow" />
            <Row
              label="许可证"
              value="Apache License 2.0"
              actions={(
                <button className="about-link" onClick={() => void openLink(LICENSE)}>
                  <FileText size={14} />全文
                </button>
              )}
            />
          </div>
        </section>

        <section className="about-card">
          <div className="about-card-head">
            <span className="about-card-icon"><BookOpen size={18} /></span>
            <b>开源致谢</b>
            <HelpTip
              label="开源致谢：查看说明"
              text="CosyVoice3、IndexTTS-2.5、GPT-SoVITS V5、VoxCPM2 的模型与推理代码版权归各自上游作者所有；本应用是独立客户端，与各上游无隶属关系。"
            />
          </div>
          <div className="about-rows">
            <Row label="CosyVoice3" value="FunAudioLLM · Apache-2.0" actions={(
              <button className="about-link" onClick={() => void openLink(COSYVOICE)}><ExternalLink size={14} />仓库</button>
            )} />
            <Row label="IndexTTS-2.5" value="IndexTeam · Code Apache-2.0" actions={(
              <button className="about-link" onClick={() => void openLink(INDEXTTS)}><ExternalLink size={14} />仓库</button>
            )} />
            <Row label="GPT-SoVITS V5" value="RVC-Boss · Code MIT" actions={(
              <button className="about-link" onClick={() => void openLink(GSV)}><ExternalLink size={14} />仓库</button>
            )} />
            <Row label="VoxCPM2" value="OpenBMB · Apache-2.0" actions={(
              <button className="about-link" onClick={() => void openLink(VOXCPM)}><ExternalLink size={14} />仓库</button>
            )} />
            <Row label="Electron" value="MIT" actions={(
              <button className="about-link" onClick={() => void openLink(ELECTRON)}><ExternalLink size={14} />主页</button>
            )} />
            <Row label="React" value="MIT" actions={(
              <button className="about-link" onClick={() => void openLink(REACT)}><ExternalLink size={14} />主页</button>
            )} />
            <Row label="Material Color" value="material-color-utilities · Apache-2.0" actions={(
              <button className="about-link" onClick={() => void openLink(MCU)}><ExternalLink size={14} />仓库</button>
            )} />
            <Row label="Lucide" value="图标集 · ISC" actions={(
              <button className="about-link" onClick={() => void openLink(LUCIDE)}><ExternalLink size={14} />主页</button>
            )} />
            <Row label="Zustand" value="状态管理 · MIT" actions={(
              <button className="about-link" onClick={() => void openLink(ZUSTAND)}><ExternalLink size={14} />仓库</button>
            )} />
          </div>
        </section>
        </div>
      </div>

      {note && <div className="about-toast" role="status">{note}</div>}

      <footer className="about-foot">
        © 2026 Yuukisnow · 以 Apache License 2.0 发布 · 本软件按「原样」提供，不附带任何明示或暗示的担保。
      </footer>
    </div>
  );
}
