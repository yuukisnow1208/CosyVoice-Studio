import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  CloudDownload, Loader2, Cpu, HardDrive, FileArchive, Package, Boxes, ChevronDown,
} from 'lucide-react';
import { useStudio } from '../store';
import type { LocalEngineInfo, UnifiedProviderStatus } from '../types';
import { confirmDownload, runResumable } from '../downloadSession';
import { Dropdown } from './Dropdown';
import {
  LOCAL_PROVIDERS, providerArchiveName, providerById, providerDefaultVariant,
  providerEnvSizeLabel, providerModelSizeLabel, providerVariantLabel,
} from '../providers';
import { useShallow } from 'zustand/react/shallow';

function ComponentsMenu({ label, ariaLabel, children }: {
  label: string;
  ariaLabel: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const place = (popH = 420, popW = Math.min(480, window.innerWidth - 24)) => {
    const btn = ref.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const m = 12;
    let top = r.bottom + 6;
    if (top + popH > window.innerHeight - m) top = Math.max(m, r.top - popH - 6);
    let left = r.right - popW;
    left = Math.min(Math.max(m, left), Math.max(m, window.innerWidth - popW - m));
    setPos({ left, top });
  };

  const toggle = () => {
    if (open) { setOpen(false); return; }
    place();
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const pop = popRef.current;
      if (pop) place(pop.offsetHeight, pop.offsetWidth);
    };
    measure();
    const onReflow = () => measure();
    window.addEventListener('resize', onReflow);
    document.addEventListener('scroll', onReflow, true);
    return () => {
      window.removeEventListener('resize', onReflow);
      document.removeEventListener('scroll', onReflow, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || popRef.current?.contains(t)) return;
      if (t instanceof Element && t.closest('.cs-dd-pop')) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="cs-dd" ref={ref}>
      <button
        type="button"
        className={`cs-dd-btn ${open ? 'open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggle}
      >
        <span className="cs-dd-label">{label}</span>
        <ChevronDown size={15} className="cs-dd-chev" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          className="cs-dd-pop dl-comp-pop"
          role="dialog"
          aria-label={ariaLabel}
          style={{ position: 'fixed', left: pos.left, top: pos.top }}
        >
          {children(() => setOpen(false))}
        </div>,
        document.getElementById('app') ?? document.body,
      )}
    </div>
  );
}

function CompRow({ icon, title, sub, warn, children }: {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  warn?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="dl-comp-row">
      <div className="dl-comp-txt">
        <b>{icon}{title}</b>
        {sub && <span>{sub}</span>}
        {warn && <span className="dl-comp-warn">{warn}</span>}
      </div>
      <div className="dl-comp-ctl">{children}</div>
    </div>
  );
}

/** 设置 → 下载管理：全部本地引擎的模型、运行环境与附加资源。 */
export function DownloadsPage() {
  const {
    beginInstall, clearInstall, showDialog, reconnectBackend, setRestartHint, installJob,
    localEngine, localEngines, localEngineSaving, setLocalEngineConfig, refreshLocalEngines,
  } = useStudio(useShallow((s) => ({ beginInstall: s.beginInstall, clearInstall: s.clearInstall, showDialog: s.showDialog, reconnectBackend: s.reconnectBackend, setRestartHint: s.setRestartHint, installJob: s.installJob, localEngine: s.localEngine, localEngines: s.localEngines, localEngineSaving: s.localEngineSaving, setLocalEngineConfig: s.setLocalEngineConfig, refreshLocalEngines: s.refreshLocalEngines })));
  const jobActive = !!installJob && installJob.phase !== 'done' && installJob.phase !== 'error';

  return (
    <div className="dl-page">
      <div className="dl-stack">
      <ProvidersSection
        jobActive={jobActive}
        localEngine={localEngine}
        localEngines={localEngines}
        localEngineSaving={localEngineSaving}
        setLocalEngineConfig={setLocalEngineConfig}
        refreshLocalEngines={refreshLocalEngines}
        beginInstall={beginInstall}
        clearInstall={clearInstall}
        showDialog={showDialog}
        reconnectBackend={reconnectBackend}
        setRestartHint={setRestartHint}
      />
      </div>
    </div>
  );
}

function ProvidersSection({
  jobActive, localEngine, localEngines, localEngineSaving, setLocalEngineConfig,
  refreshLocalEngines, beginInstall, clearInstall, showDialog, reconnectBackend, setRestartHint,
}: {
  jobActive: boolean;
  localEngine: string;
  localEngines: LocalEngineInfo[];
  localEngineSaving: boolean;
  setLocalEngineConfig(id: string, patch: { variant?: string; device?: string }): Promise<boolean>;
  refreshLocalEngines(): Promise<void>;
  beginInstall: (job: {
    kind: 'env-gpu' | 'env-cpu' | 'models' | 'app-update';
    title: string; subtitle?: string; canPause?: boolean; canCancel?: boolean;
  }) => void;
  clearInstall(): void;
  showDialog: (d: {
    tone: 'ok' | 'warn' | 'error'; title: string; message: string;
    confirmLabel?: string; cancelLabel?: string; onConfirm?: () => void; onCancel?: () => void;
  }) => void;
  reconnectBackend(): Promise<boolean>;
  setRestartHint(msg: string): void;
}) {
  const bridge = typeof window !== 'undefined' ? window.studio?.providers : undefined;
  const [statuses, setStatuses] = useState<Record<string, UnifiedProviderStatus>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [modelPick, setModelPick] = useState<Record<string, string>>({});

  const refresh = async () => {
    if (!bridge) { setLoading(false); return; }
    try {
      const list = await bridge.status();
      const next: Record<string, UnifiedProviderStatus> = {};
      list.forEach((s) => { next[s.id] = s; });
      setStatuses(next);
    } catch { /* keep previous */ }
    setLoading(false);
    await refreshLocalEngines();
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runJob = async (
    key: string,
    job: { kind: 'env-gpu' | 'env-cpu' | 'models' | 'app-update'; title: string; subtitle?: string },
    action: () => Promise<{ ok: boolean; message: string }>,
    failTitle: string,
  ) => {
    if (!bridge || busy || jobActive) return { ok: false, message: '' };
    setBusy(key);
    beginInstall({ ...job, canPause: true, canCancel: true });
    const r = await runResumable(action);
    clearInstall();
    setBusy('');
    await refresh();
    if (!r.ok && r.message !== '已取消') {
      showDialog({ tone: 'error', title: failTitle, message: r.message || '未知错误' });
    }
    return r;
  };

  const installModel = async (id: string) => {
    const prov = providerById(id);
    if (!bridge || !prov) return;
    const model = prov.assets.model || {};
    const variants: { id: string; label?: string }[] = model.variants || [];
    const variant = modelPick[id] || variants[0]?.id || 'lite';
    const variantLabel = variants.find((v) => v.id === variant)?.label || '';
    const label = model.archive || model.dir_name || model.repo || prov.name;
    const size = providerModelSizeLabel(id);
    const ok = await confirmDownload({
      title: `下载 ${prov.name} 模型`,
      message: `将从 ModelScope 下载 ${label}${variantLabel ? `（${variantLabel}）` : ''}${size ? `，${size}` : ''}并自动解压安装。下载过程中可暂停或取消，取消会自动删除临时文件。确定开始吗？`,
    });
    if (!ok) return;
    const r = await runJob(
      `${id}:model`,
      {
        kind: 'models',
        title: `正在下载 ${prov.name} 模型`,
        subtitle: `${label}${size ? ` · ${size}` : ''} · 来自 ModelScope`,
      },
      () => bridge.installModel(id, prov.builtin ? { variant } : undefined),
      `${prov.name} 模型下载失败`,
    );
    if (r.ok && prov.builtin) {
      setRestartHint(`${prov.name} 模型已安装，重启应用后加载新模型。`);
    }
  };

  const uninstallModel = (id: string) => {
    const prov = providerById(id);
    if (!bridge || !prov) return;
    const st = statuses[id];
    showDialog({
      tone: 'warn',
      title: prov.builtin ? `卸载 ${prov.name} 模型` : `卸载 ${prov.name}`,
      message: prov.builtin
        ? `将删除 ${st?.model.path || '模型目录'} 下的模型权重，卸载后需要重新下载。确定卸载吗？`
        : `将删除应用数据目录中 ${prov.name} 的源码、模型文件与运行环境，卸载后如需使用必须重新下载。确定卸载吗？`,
      confirmLabel: '卸载',
      cancelLabel: '取消',
      onConfirm: () => { void (async () => {
        setBusy(`${id}:model`);
        const r = await bridge.uninstallModel(id);
        setBusy('');
        await refresh();
        showDialog({
          tone: r.ok ? 'ok' : 'error',
          title: r.ok ? '已卸载' : '无法卸载',
          message: r.message || '未知错误',
        });
      })(); },
    });
  };

  const installEnv = async (id: string, kind: 'gpu' | 'cpu') => {
    const prov = providerById(id);
    if (!bridge || !prov) return;
    const kindLabel = kind === 'gpu' ? 'GPU' : 'CPU';
    const archive = providerArchiveName(id, kind) || `${kindLabel} 环境包`;
    const size = providerEnvSizeLabel(id, kind);
    const ok = await confirmDownload({
      title: `下载 ${prov.name} ${kindLabel} 运行环境`,
      message: `将从 ModelScope 下载 ${archive}${size ? `（${size}）` : ''}并自动解压安装。下载过程中可暂停或取消，取消会自动删除临时文件。确定开始吗？`,
    });
    if (!ok) return;
    const r = await runJob(
      `${id}:env:${kind}`,
      {
        kind: kind === 'gpu' ? 'env-gpu' : 'env-cpu',
        title: `正在下载 ${prov.name} ${kindLabel} 运行环境`,
        subtitle: `${archive}${size ? ` · ${size}` : ''} · 来自 ModelScope`,
      },
      () => bridge.installEnv(id, kind),
      `${prov.name} ${kindLabel} 运行环境下载失败`,
    );
    if (r.ok && prov.builtin) {
      setRestartHint(`${kindLabel} 推理环境已安装，重启应用后启用新环境。`);
    }
  };

  const uninstallEnv = (id: string, kind: 'gpu' | 'cpu') => {
    const prov = providerById(id);
    if (!bridge || !prov) return;
    const kindLabel = kind === 'gpu' ? 'GPU' : 'CPU';
    showDialog({
      tone: 'warn',
      title: `卸载 ${prov.name} ${kindLabel} 运行环境`,
      message: `将删除已安装的 ${kindLabel} 运行环境，卸载后需要重新下载。确定卸载吗？`,
      confirmLabel: '卸载',
      cancelLabel: '取消',
      onConfirm: () => { void (async () => {
        setBusy(`${id}:env:${kind}`);
        const r = await bridge.uninstallEnv(id, kind);
        setBusy('');
        await refresh();
        if (prov.builtin) setRestartHint(`${kindLabel} 推理环境已卸载，重启应用后生效。`);
        if (!r.ok) showDialog({ tone: 'error', title: '无法卸载', message: r.message || '未知错误' });
      })(); },
    });
  };

  const installExtra = async (id: string, extraId: string) => {
    const prov = providerById(id);
    const extra = (prov?.assets.extras || []).find((x: any) => x.id === extraId);
    if (!bridge || !prov || !extra) return;
    const extraName = extra.name || extra.id;
    const label = extra.archive || extra.dir_name || extra.repo || extraName;
    const size = extra.size_label || '';
    const ok = await confirmDownload({
      title: `下载 ${extraName}`,
      message: `将从 ModelScope 下载 ${label}${size ? `（${size}）` : ''}并自动解压安装。下载过程中可暂停或取消，取消会自动删除临时文件。确定开始吗？`,
    });
    if (!ok) return;
    const r = await runJob(
      `${id}:extra:${extraId}`,
      {
        kind: 'models',
        title: `正在下载 ${extraName}`,
        subtitle: `${label}${size ? ` · ${size}` : ''} · 来自 ModelScope`,
      },
      () => bridge.installExtra(id, extraId),
      `${extraName} 下载失败`,
    );
    if (r.ok && prov.builtin && extraId === 'ov') {
      await reconnectBackend();
      await refresh();
    }
  };

  const uninstallExtra = (id: string, extraId: string) => {
    const prov = providerById(id);
    const extra = (prov?.assets.extras || []).find((x: any) => x.id === extraId);
    if (!bridge || !prov || !extra) return;
    const extraName = extra.name || extra.id;
    showDialog({
      tone: 'warn',
      title: `卸载 ${extraName}`,
      message: `将删除已安装的 ${extraName}，卸载后需要重新下载。确定卸载吗？`,
      confirmLabel: '卸载',
      cancelLabel: '取消',
      onConfirm: () => { void (async () => {
        setBusy(`${id}:extra:${extraId}`);
        const r = await bridge.uninstallExtra(id, extraId);
        setBusy('');
        await refresh();
        showDialog({
          tone: r.ok ? 'ok' : 'error',
          title: r.ok ? '已卸载' : '无法卸载',
          message: r.message || '未知错误',
        });
      })(); },
    });
  };

  const commitVariant = async (id: string, value: string) => {
    const ok = await setLocalEngineConfig(id, { variant: value });
    if (!ok) {
      showDialog({
        tone: 'error',
        title: '保存引擎配置失败',
        message: useStudio.getState().localEngineError || '未知错误',
      });
    }
    await refresh();
  };

  const downloadsFocus = useStudio((s) => s.downloadsFocus);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (!downloadsFocus) return;
    const el = itemRefs.current[downloadsFocus.engine];
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(downloadsFocus.engine);
    const timer = window.setTimeout(() => {
      setFlash(null);
      useStudio.setState({ downloadsFocus: null });
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [downloadsFocus]);

  const readyCount = LOCAL_PROVIDERS.filter((p) => statuses[p.id]?.installed).length;

  return (
    <div className="set-block dl-models">
      <div className="set-block-head">
        <span className="set-block-icon"><Boxes size={20} /></span>
        <div>
          <b>本地引擎</b>
          <span>{loading ? '检测中…' : `${readyCount} / ${LOCAL_PROVIDERS.length} 已就绪`}</span>
        </div>
      </div>
      <div className="set-card">
        {!bridge ? (
          <div className="set-row">
            <div className="set-row-txt">
              <b>浏览器预览</b>
              <span>本地引擎的下载与管理需要应用运行环境。</span>
            </div>
          </div>
        ) : LOCAL_PROVIDERS.map((prov) => {
          const st = statuses[prov.id];
          const info = localEngines.find((e) => e.id === prov.id);
          const model = prov.assets.model || {};
          const modelLabel = model.archive || model.dir_name || model.repo || prov.name;
          const modelSize = providerModelSizeLabel(prov.id);
          const modelVariants: { id: string; label?: string }[] = model.variants || [];
          const modelVariant = modelVariants.length > 0
            ? (modelPick[prov.id] || modelVariants[0]?.id || 'lite')
            : '';
          const modelInstalled = !!st?.model.installed;
          const env = st?.env;
          const isCurrent = localEngine === prov.id;
          const variantField = (prov.param_schema || []).find((f) => f.type === 'variant');
          const runtimeVariant = (info as (LocalEngineInfo & { variant?: string }) | undefined)?.variant
            || st?.variant
            || (variantField ? providerDefaultVariant(prov.id) : '');
          const stateBadge = !st
            ? '检测中…'
            : modelInstalled && env?.installed
              ? '已就绪'
              : modelInstalled
                ? '缺少运行环境'
                : '未安装';
          const metaParts = [
            prov.license,
            `${prov.sample_rate} Hz`,
            prov.python_label,
          ].filter(Boolean);
          const anyBusy = (key: string) => busy === key || jobActive;

          return (
            <div
              className={`dl-eng-item${flash === prov.id ? ' dl-focus' : ''}`}
              key={prov.id}
              ref={(el) => { itemRefs.current[prov.id] = el; }}
            >
              <div className="set-row">
                <div className="set-row-txt">
                  <b>
                    <Package size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                    {prov.name}
                    {isCurrent && <span className="st-env-badge dl-eng-current">当前引擎</span>}
                  </b>
                  <span>{prov.description}</span>
                  <span>{metaParts.join(' · ')}</span>
                </div>
                <div className="set-row-ctl">
                  <span className={`st-env-badge ${modelInstalled && env?.installed ? 'ok' : ''}`}>{stateBadge}</span>
                  <ComponentsMenu label="全部组件" ariaLabel={`${prov.name} 全部组件`}>
                    {(close) => (
                      <>
                        <CompRow
                          icon={<FileArchive size={14} />}
                          title="模型"
                          sub={`${modelLabel}${modelSize ? ` · ${modelSize}` : ''}`}
                        >
                          {modelInstalled ? (
                            <>
                              <span className="st-env-badge ok">已安装</span>
                              {prov.builtin && (
                                <button
                                  className="cs-ghost sm"
                                  disabled={anyBusy(`${prov.id}:model`)}
                                  onClick={() => { close(); uninstallModel(prov.id); }}
                                >
                                  卸载
                                </button>
                              )}
                              {!prov.builtin && st?.canUninstall && (
                                <button
                                  className="cs-ghost sm"
                                  disabled={anyBusy(`${prov.id}:model`)}
                                  onClick={() => { close(); uninstallModel(prov.id); }}
                                >
                                  卸载
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              {modelVariants.length > 1 && (
                                <Dropdown
                                  value={modelVariant}
                                  ariaLabel={`${prov.name} 模型包`}
                                  options={modelVariants.map((v) => ({ value: v.id, label: v.label || v.id }))}
                                  onChange={(v) => setModelPick((m) => ({ ...m, [prov.id]: v }))}
                                />
                              )}
                              <button
                                className="cs-tonal sm"
                                disabled={anyBusy(`${prov.id}:model`) || !st}
                                onClick={() => { close(); void installModel(prov.id); }}
                              >
                                {busy === `${prov.id}:model` ? <Loader2 size={18} className="spin" /> : <CloudDownload size={18} />}
                                在线下载模型
                              </button>
                            </>
                          )}
                        </CompRow>

                        {(['gpu', 'cpu'] as const).map((kind) => {
                          const kindLabel = kind === 'gpu' ? 'GPU' : 'CPU';
                          const archive = providerArchiveName(prov.id, kind);
                          const size = providerEnvSizeLabel(prov.id, kind);
                          const installed = kind === 'gpu' ? !!env?.gpuInstalled : !!env?.cpuInstalled;
                          const incompatible = kind === 'gpu' ? env?.gpuCompatible === false : env?.cpuCompatible === false;
                          return (
                            <CompRow
                              key={kind}
                              icon={<Cpu size={14} />}
                              title={`${kindLabel} 运行环境`}
                              sub={<>{archive}{size ? ` · ${size}` : ''}</>}
                              warn={incompatible ? '环境不兼容，请重新下载' : undefined}
                            >
                              {installed ? (
                                <>
                                  <span className="st-env-badge ok">已安装</span>
                                  <button
                                    className="cs-ghost sm"
                                    disabled={anyBusy(`${prov.id}:env:${kind}`)}
                                    onClick={() => { close(); uninstallEnv(prov.id, kind); }}
                                  >
                                    卸载
                                  </button>
                                </>
                              ) : (
                                <button
                                  className="cs-tonal sm"
                                  disabled={anyBusy(`${prov.id}:env:${kind}`) || !st}
                                  onClick={() => { close(); void installEnv(prov.id, kind); }}
                                >
                                  {busy === `${prov.id}:env:${kind}` ? <Loader2 size={18} className="spin" /> : <CloudDownload size={18} />}
                                  在线下载
                                </button>
                              )}
                            </CompRow>
                          );
                        })}

                        {(prov.assets.extras || []).map((extra: any) => {
                          const extraSt = st?.extras?.[extra.id];
                          const extraName = extra.name || extra.id;
                          const extraSize = extra.size_label || '';
                          const extraInstalled = !!extraSt?.installed;
                          return (
                            <CompRow
                              key={extra.id}
                              icon={<HardDrive size={14} />}
                              title={extraName}
                              sub={<>{extra.archive || extra.dir_name || extra.repo}{extraSize ? ` · ${extraSize}` : ''}</>}
                            >
                              {extraInstalled ? (
                                <>
                                  <span className="st-env-badge ok">已安装</span>
                                  <button
                                    className="cs-ghost sm"
                                    disabled={anyBusy(`${prov.id}:extra:${extra.id}`)}
                                    onClick={() => { close(); uninstallExtra(prov.id, extra.id); }}
                                  >
                                    卸载
                                  </button>
                                </>
                              ) : (
                                <button
                                  className="cs-tonal sm"
                                  disabled={anyBusy(`${prov.id}:extra:${extra.id}`)}
                                  onClick={() => { close(); void installExtra(prov.id, extra.id); }}
                                >
                                  {busy === `${prov.id}:extra:${extra.id}` ? <Loader2 size={18} className="spin" /> : <CloudDownload size={18} />}
                                  在线下载
                                </button>
                              )}
                            </CompRow>
                          );
                        })}

                        {variantField && (
                          <CompRow title={variantField.label} sub={providerVariantLabel(prov.id, runtimeVariant)}>
                            <Dropdown
                              value={runtimeVariant}
                              ariaLabel={`${prov.name} ${variantField.label}`}
                              options={(prov.variants || []).map((v) => ({ value: v.id, label: v.label || v.id }))}
                              onChange={(v) => void commitVariant(prov.id, v)}
                            />
                            {localEngineSaving && <Loader2 size={18} className="spin" />}
                          </CompRow>
                        )}
                      </>
                    )}
                  </ComponentsMenu>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
