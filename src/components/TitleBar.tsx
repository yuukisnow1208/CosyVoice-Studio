import { useEffect, useRef, useState } from 'react';
import { AudioWaveform, Moon, Sun, Minus, Square, X, ChevronDown, ChevronRight, Check, Loader2, Download, Cpu, Globe, Pause, Layers } from 'lucide-react';
import { useStudio } from '../store';
import { LOCAL_PROVIDERS, isProviderUsable, providerById, providerDefaultVariant, providerName, providerStateText, providerVariantShort, titleDeviceText } from '../providers';
import { ALI_MODELS, MINIMAX_MODELS } from '../cloud/catalog';
import { cosyModelChoiceView, variantFamilyChoiceView, type CosyChoiceId, type VariantFamilyChoiceView } from '../modelChoices';
import type { AliModel, MinimaxModel } from '../types';
import { useShallow } from 'zustand/react/shallow';

/**
 * M3 top app bar. Only app-level concerns live here: identity, the model
 * switcher, backend status, theme, window controls.
 *
 * The old global search box was removed on purpose — it only ever filtered the
 * 声音广场 page, so from any other page typing into it did nothing at all.
 * Search now sits on the page it actually searches.
 */
export function TitleBar() {
  const {
    theme, toggleTheme, lang, setLang, health, serverOnline, serverPhase,
    models, modelSwitching, modelError,
    devices, activeDevice, inferEngine, ovModelDir,
    engine, localEngine, localEngines, setEngine, setLocalEngine,
    localEngineSaving, localEngineError, setLocalEngineConfig,
    trainingAssetActive, weightSwitching, openWeightModal, openDownloads,
    cloud, aliParams, minimaxParams, setAliParams, setMinimaxParams,
    installJob, patchInstall,
  } = useStudio(useShallow((s) => ({ theme: s.theme, toggleTheme: s.toggleTheme, lang: s.lang, setLang: s.setLang, health: s.health, serverOnline: s.serverOnline, serverPhase: s.serverPhase, models: s.models, modelSwitching: s.modelSwitching, modelError: s.modelError, devices: s.devices, activeDevice: s.activeDevice, inferEngine: s.inferEngine, ovModelDir: s.ovModelDir, engine: s.engine, localEngine: s.localEngine, localEngines: s.localEngines, setEngine: s.setEngine, setLocalEngine: s.setLocalEngine, localEngineSaving: s.localEngineSaving, localEngineError: s.localEngineError, setLocalEngineConfig: s.setLocalEngineConfig, trainingAssetActive: s.trainingAssetActive, weightSwitching: s.weightSwitching, openWeightModal: s.openWeightModal, openDownloads: s.openDownloads, cloud: s.cloud, aliParams: s.aliParams, minimaxParams: s.minimaxParams, setAliParams: s.setAliParams, setMinimaxParams: s.setMinimaxParams, installJob: s.installJob, patchInstall: s.patchInstall })));
  const [maximized, setMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [flyout, setFlyout] = useState<{ group: string; top: number; left: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const booting = !serverOnline && serverPhase === 'starting';
  const offline = !serverOnline && !booting;
  const bootStateNote = booting ? '后端启动中…' : offline ? '后端离线' : '';
  const busy = modelSwitching || localEngineSaving || !!weightSwitching;

  useEffect(() => {
    window.studio?.win.onMaximized(setMaximized);
  }, []);

  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  useEffect(() => {
    if (!menuOpen) setFlyout(null);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setFlyout(null);
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFlyout(null);
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const clearFlyoutTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleFlyoutClose = () => {
    clearFlyoutTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setFlyout(null);
    }, 160);
  };

  const openFlyout = (group: string, row: HTMLElement) => {
    clearFlyoutTimer();
    const rowRect = row.getBoundingClientRect();
    const panelRect = menuPanelRef.current?.getBoundingClientRect();
    const width = 252;
    const gap = 8;
    const margin = 12;
    let left = (panelRect ? panelRect.right : rowRect.right) + gap;
    if (left + width > window.innerWidth - margin) {
      const fallbackLeft = (panelRect ? panelRect.left : rowRect.left) - gap - width;
      left = fallbackLeft >= margin ? fallbackLeft : Math.max(margin, window.innerWidth - margin - width);
    }
    const top = Math.max(margin, Math.min(rowRect.top, window.innerHeight - margin - 238));
    setFlyout({ group, top, left });
  };

  const closeMenu = () => {
    clearFlyoutTimer();
    setFlyout(null);
    setMenuOpen(false);
  };

  const cosyName = providerById('cosyvoice')?.name || 'CosyVoice3';
  const cosyFamilyActive = engine === 'local' && localEngine === 'cosyvoice';
  const cosyChoices = cosyModelChoiceView({
    models,
    inferEngine,
    ovModelDir,
    healthModel: health?.model,
    familyActive: cosyFamilyActive,
    online: serverOnline,
    bootStateNote,
    busy,
  });
  const cosyActive = cosyChoices.options.find((o) => o.active);

  const variantFamilies = new Map<string, VariantFamilyChoiceView>();
  for (const p of LOCAL_PROVIDERS) {
    const vf = (p.param_schema || []).find((f) => f.type === 'variant');
    const vs = p.variants || [];
    if (!vf || vs.length <= 1) continue;
    const info = localEngines.find((e) => e.id === p.id);
    const ready = !!info && isProviderUsable(p.id, info);
    const stateNote = !info
      ? (bootStateNote || '状态读取中')
      : providerStateText(p.id, info)
        || (info.state === 'loading' ? '加载中' : info.state === 'error' ? '启动失败' : '');
    variantFamilies.set(p.id, variantFamilyChoiceView({
      variants: vs,
      activeVariant: info?.variant || providerDefaultVariant(p.id),
      familyActive: engine === 'local' && localEngine === p.id,
      ready,
      stateNote,
      online: serverOnline,
      bootStateNote,
      busy,
    }));
  }

  const cloudActive = engine !== 'local';
  const cloudLabel = engine === 'volc' ? '火山引擎' : engine === 'ali' ? '百炼' : engine === 'minimax' ? 'MiniMax' : '';
  const localProvider = providerById(localEngine);
  const localBuiltin = !!localProvider?.builtin;
  const localExt = !cloudActive && !localBuiltin;
  const localExtInfo = localExt ? localEngines.find((e) => e.id === localEngine) : undefined;
  const deviceText = titleDeviceText({
    localExt,
    extDevice: localExtInfo?.device,
    devices,
    activeDevice,
    inferEngine,
  });
  const localExtLabel = providerName(localEngine);
  const variantField = (localProvider?.param_schema || []).find((f) => f.type === 'variant');
  const localVariant = localEngines.find((e) => e.id === localEngine)?.variant || providerDefaultVariant(localEngine);
  const TRAINABLE_ENGINES = ['cosyvoice', 'gsv5', 'voxcpm'];
  const weightEngine = localEngine;
  const weightTrainable = engine === 'local' && TRAINABLE_ENGINES.includes(localEngine);
  const weightOvLocked = localEngine === 'cosyvoice' && inferEngine.startsWith('ov');
  const showWeightEntry = weightTrainable && !weightOvLocked;
  const showWeightFor = (eid: string) => engine === 'local' && localEngine === eid && showWeightEntry;
  const weightActive = trainingAssetActive[weightEngine];
  const canJumpMissing = serverOnline && !busy && !bootStateNote;
  const goDownloads = (eid: string) => {
    closeMenu();
    openDownloads(eid);
  };
  const weightShort = (eid: string) => {
    const a = trainingAssetActive[eid];
    if (!a) return '';
    if (a.kind === 'trained' || a.kind === 'partial') return a.name || '已训练';
    if (a.kind === 'custom') return '自定义权重';
    return '原始权重';
  };
  const cosyWeight = trainingAssetActive.cosyvoice;
  const cosyTrainedLabel = cosyWeight && (cosyWeight.kind === 'trained' || cosyWeight.kind === 'partial' || cosyWeight.kind === 'custom')
    ? (cosyWeight.name || (cosyWeight.kind === 'custom' ? '自定义权重' : '已训练'))
    : '';
  const extWeight = localExt ? trainingAssetActive[localEngine] : undefined;
  const extWeightLabel = extWeight && extWeight.kind !== 'base'
    ? ` · ${extWeight.kind === 'custom' ? '自定义' : (extWeight.name || '已训练')}`
    : '';
  const pillLabel = cloudActive
    ? `云端 · ${cloudLabel}`
    : localExt
      ? `${localExtLabel} · ${variantField ? providerVariantShort(localEngine, localVariant) : '固定模型'}${extWeightLabel}`
      : cosyTrainedLabel
        ? `${cosyName} · ${cosyTrainedLabel}`
        : cosyActive
          ? `${cosyName} · ${cosyActive.label}`
          : booting
            ? '加载中'
            : offline
              ? '本地模型'
              : health?.loaded === false ? '模型未加载' : cosyName;
  const localExtProviders = LOCAL_PROVIDERS.filter((p) => !p.builtin);
  const cloudBridge = typeof window !== 'undefined' && !!window.studio?.cloud;
  const flyoutProvider = flyout ? providerById(flyout.group) : undefined;
  const flyoutFamily = flyout ? variantFamilies.get(flyout.group) : undefined;

  const pickLocal = async (id: string, variant?: string) => {
    closeMenu();
    const st = useStudio.getState();
    if (id !== st.localEngine) {
      const ok = await st.setLocalEngine(id);
      if (!ok) return;
    }
    st.setEngine('local');
    if (variant) {
      const curVariant = useStudio.getState().localEngines.find((e) => e.id === id)?.variant || providerDefaultVariant(id);
      if (curVariant !== variant) await useStudio.getState().setLocalEngineConfig(id, { variant });
    }
  };

  const pickCosy = async (choice: CosyChoiceId) => {
    closeMenu();
    await useStudio.getState().selectCosyChoice(choice, inferEngine.startsWith('ov') ? inferEngine : undefined);
  };

  const pickCloud = (provider: 'volc' | 'ali' | 'minimax', model?: AliModel | MinimaxModel) => {
    closeMenu();
    setEngine(provider);
    if (provider === 'ali' && model) setAliParams({ model: model as AliModel });
    if (provider === 'minimax' && model) setMinimaxParams({ model: model as MinimaxModel });
  };

  return (
    <div className="cs-titlebar">
      <div className="cs-brand">
        <span className="cs-logo"><AudioWaveform size={18} /></span>
        <b>Voice Desktop</b>
      </div>

      <div className="cs-title-right">
        <button
          className="cs-iconbtn"
          onClick={() => setLang(lang === 'en' ? 'zh' : 'en')}
          aria-label="切换界面语言"
          title="切换界面语言"
        >
          <Globe size={20} />
        </button>

        <button className="cs-iconbtn" onClick={toggleTheme} aria-label="切换深浅模式" title="切换深浅模式">
          {theme === 'light' ? <Moon size={20} /> : <Sun size={20} />}
        </button>

        <div className="cs-model-wrap" ref={menuRef}>
          <button
            className={`cs-model-pill ${busy ? 'switching' : ''}`}
            onClick={() => {
              useStudio.setState({ modelError: null, localEngineError: '' });
              clearFlyoutTimer();
              setFlyout(null);
              setMenuOpen(!menuOpen);
            }}
            aria-haspopup="listbox" aria-expanded={menuOpen}
            title="切换模型"
          >
            {busy ? <><Loader2 size={16} className="spin" />切换中…</> : <><span className="cs-model-pill-txt">{pillLabel}</span><ChevronDown size={16} /></>}
          </button>
          {menuOpen && (
            <div
              className="cs-model-menu"
              ref={menuPanelRef}
              role="listbox"
              aria-label="模型选择"
              onScroll={() => { clearFlyoutTimer(); setFlyout(null); }}
            >
              <div className="cs-model-group-title">本地模型</div>

              <button
                className={`cs-model-item cs-model-family ${cosyFamilyActive ? 'active' : ''} ${!cosyChoices.available && !bootStateNote ? 'missing' : ''}`}
                aria-haspopup="menu"
                aria-expanded={flyout?.group === 'cosyvoice'}
                onMouseEnter={(e) => openFlyout('cosyvoice', e.currentTarget)}
                onMouseLeave={scheduleFlyoutClose}
                onFocus={(e) => openFlyout('cosyvoice', e.currentTarget)}
                onClick={(e) => {
                  if (!cosyChoices.available && canJumpMissing) goDownloads('cosyvoice');
                  else openFlyout('cosyvoice', e.currentTarget);
                }}
              >
                <span className="cs-model-item-name">
                  {cosyName}
                  <em className={!cosyChoices.available && !bootStateNote ? 'miss' : ''}>{cosyChoices.familySub}</em>
                </span>
                <span className="cs-model-item-right">
                  {cosyFamilyActive && <Check size={18} />}
                  <ChevronRight size={16} className="cs-model-family-chevron" />
                </span>
              </button>

              {localExtProviders.map((p) => {
                const family = variantFamilies.get(p.id);
                if (family) {
                  const on = engine === 'local' && localEngine === p.id;
                  return (
                    <button
                      key={p.id}
                      className={`cs-model-item cs-model-family ${on ? 'active' : ''} ${!family.available && !bootStateNote ? 'missing' : ''}`}
                      aria-haspopup="menu"
                      aria-expanded={flyout?.group === p.id}
                      onMouseEnter={(e) => openFlyout(p.id, e.currentTarget)}
                      onMouseLeave={scheduleFlyoutClose}
                      onFocus={(e) => openFlyout(p.id, e.currentTarget)}
                      onClick={(e) => {
                        if (!family.available && canJumpMissing) goDownloads(p.id);
                        else openFlyout(p.id, e.currentTarget);
                      }}
                    >
                      <span className="cs-model-item-name">
                        {p.name}
                        <em className={!family.available && !bootStateNote ? 'miss' : ''}>{family.familySub}</em>
                      </span>
                      <span className="cs-model-item-right">
                        {on && <Check size={18} />}
                        <ChevronRight size={16} className="cs-model-family-chevron" />
                      </span>
                    </button>
                  );
                }
                const e = localEngines.find((x) => x.id === p.id);
                const ready = !!e && isProviderUsable(p.id, e);
                const stateNote = !e
                  ? (bootStateNote || '状态读取中')
                  : providerStateText(p.id, e)
                    || (e.state === 'loading' ? '加载中' : e.state === 'error' ? '启动失败' : '');
                const on = engine === 'local' && localEngine === p.id;
                const jump = !ready && canJumpMissing;
                return (
                  <button
                    key={p.id}
                    role="option"
                    aria-selected={on}
                    className={`cs-model-item ${on ? 'active' : ''} ${ready ? '' : 'missing'}`}
                    disabled={busy || (!ready && !jump)}
                    onClick={() => {
                      if (jump) goDownloads(p.id);
                      else if (on) closeMenu();
                      else void pickLocal(p.id);
                    }}
                  >
                    <span className="cs-model-item-name">
                      {p.name}
                      <em className={ready ? '' : 'miss'}>{stateNote || '固定模型'}</em>
                    </span>
                    {on && <Check size={18} />}
                  </button>
                );
              })}

              {showWeightEntry && (
                <>
                  <div className="cs-model-group-title">训练权重</div>
                  <button
                    className="cs-model-item cs-model-weight"
                    disabled={busy || !serverOnline}
                    onClick={() => {
                      closeMenu();
                      openWeightModal(weightEngine);
                    }}
                  >
                    <span className="cs-model-item-name">
                      训练权重
                      <em>{weightActive ? weightShort(weightEngine) : '选择训练完成的权重'}</em>
                    </span>
                    <Layers size={16} className="cs-model-weight-icon" />
                  </button>
                </>
              )}

              <div className="cs-model-group-title">云端服务</div>
              {(['volc', 'ali', 'minimax'] as const).map((p) => {
                const keySet = cloudBridge && !!cloud?.secrets?.[p]?.set;
                const providerLabel = p === 'volc' ? '火山引擎' : p === 'ali' ? '阿里云百炼' : 'MiniMax';
                const providerNameText = p === 'volc' ? '豆包 Seed-TTS 3.0' : p === 'ali' ? 'Qwen-TTS' : 'Speech';
                if (!keySet) {
                  return (
                    <div key={p} className="cs-model-item disabled">
                      <span className="cs-model-item-name">
                        {providerLabel} · {providerNameText}
                        <em>{cloudBridge ? '未配置 API Key' : '仅桌面版可用'}</em>
                      </span>
                    </div>
                  );
                }
                if (p === 'volc') {
                  const on = engine === 'volc';
                  return (
                    <button
                      key={p}
                      role="option"
                      aria-selected={on}
                      className={`cs-model-item ${on ? 'active' : ''}`}
                      onClick={() => pickCloud('volc')}
                    >
                      <span className="cs-model-item-name">
                        火山引擎 · 豆包 Seed-TTS 3.0
                      </span>
                      {on && <Check size={18} />}
                    </button>
                  );
                }
                const rows = p === 'ali' ? ALI_MODELS : MINIMAX_MODELS;
                const activeModel = p === 'ali' ? aliParams.model : minimaxParams.model;
                return rows.map((m) => {
                  const on = engine === p && activeModel === m.id;
                  return (
                    <button
                      key={`${p}:${m.id}`}
                      role="option"
                      aria-selected={on}
                      className={`cs-model-item ${on ? 'active' : ''}`}
                      onClick={() => pickCloud(p, m.id as AliModel | MinimaxModel)}
                    >
                      <span className="cs-model-item-name">
                        {providerLabel} · {m.label}
                      </span>
                      {on && <Check size={18} />}
                    </button>
                  );
                });
              })}
              {(modelError || localEngineError) && (
                <div className="cs-model-error">{modelError || localEngineError}</div>
              )}
            </div>
          )}

          {menuOpen && flyout?.group === 'cosyvoice' && (
            <div
              className="cs-model-submenu"
              role="menu"
              aria-label={`${cosyName} 模型`}
              style={{
                top: flyout.top,
                left: flyout.left,
                maxHeight: Math.max(140, window.innerHeight - flyout.top - 12),
              }}
              onMouseEnter={clearFlyoutTimer}
              onMouseLeave={scheduleFlyoutClose}
            >
              {cosyChoices.options.map((o) => (
                <button
                  key={o.id}
                  role="menuitemradio"
                  aria-checked={o.active}
                  className={`cs-model-item ${o.active ? 'active' : ''} ${o.disabled ? 'missing' : ''}`}
                  disabled={o.disabled && !(o.missing && canJumpMissing)}
                  onClick={() => {
                    if (o.missing && canJumpMissing) goDownloads('cosyvoice');
                    else void pickCosy(o.id);
                  }}
                >
                  <span className="cs-model-item-name">
                    {o.label}
                    <em className={o.missing ? 'miss' : ''}>{o.sub}</em>
                  </span>
                  {o.active && <Check size={18} />}
                </button>
              ))}
              {showWeightFor('cosyvoice') && (
                <>
                  <div className="cs-model-submenu-sep" />
                  <button
                    className="cs-model-item"
                    disabled={busy || !serverOnline}
                    onClick={() => {
                      closeMenu();
                      openWeightModal('cosyvoice');
                    }}
                  >
                    <span className="cs-model-item-name">
                      训练权重
                      <em>{weightShort('cosyvoice') || '选择训练完成的权重'}</em>
                    </span>
                    <Layers size={16} className="cs-model-weight-icon" />
                  </button>
                </>
              )}
            </div>
          )}

          {menuOpen && flyout && flyoutProvider && flyoutFamily && (
            <div
              className="cs-model-submenu"
              role="menu"
              aria-label={`${flyoutProvider.name} 模型`}
              style={{
                top: flyout.top,
                left: flyout.left,
                maxHeight: Math.max(140, window.innerHeight - flyout.top - 12),
              }}
              onMouseEnter={clearFlyoutTimer}
              onMouseLeave={scheduleFlyoutClose}
            >
              {flyoutFamily.options.map((o) => (
                <button
                  key={o.id}
                  role="menuitemradio"
                  aria-checked={o.active}
                  className={`cs-model-item ${o.active ? 'active' : ''} ${o.disabled ? 'missing' : ''}`}
                  disabled={o.disabled && !(o.missing && canJumpMissing)}
                  onClick={() => {
                    if (o.missing && canJumpMissing) goDownloads(flyoutProvider.id);
                    else void pickLocal(flyoutProvider.id, o.id);
                  }}
                >
                  <span className="cs-model-item-name">
                    {o.label}
                    <em className={o.missing ? 'miss' : ''}>{o.sub}</em>
                  </span>
                  {o.active && <Check size={18} />}
                </button>
              ))}
              {showWeightFor(flyoutProvider.id) && (
                <>
                  <div className="cs-model-submenu-sep" />
                  <button
                    className="cs-model-item"
                    disabled={busy || !serverOnline}
                    onClick={() => {
                      const id = flyoutProvider.id;
                      closeMenu();
                      openWeightModal(id);
                    }}
                  >
                    <span className="cs-model-item-name">
                      训练权重
                      <em>{weightShort(flyoutProvider.id) || '选择训练完成的权重'}</em>
                    </span>
                    <Layers size={16} className="cs-model-weight-icon" />
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {installJob?.minimized && (
          <button
            className="cs-dl-chip"
            onClick={() => patchInstall({ minimized: false })}
            aria-label="查看下载进度"
            title="查看下载进度"
          >
            {installJob.paused || installJob.phase === 'paused'
              ? <><Pause size={14} />已暂停</>
              : <><Loader2 size={14} className="spin" />{installJob.phase === 'starting' ? '…' : `${Math.round(installJob.percent)}%`}</>}
          </button>
        )}

        <button
          className={`cs-gpu ${booting ? 'booting' : offline ? 'offline' : ''}`}
          onClick={() => useStudio.getState().openSettings('perf')}
          title="查看推理性能"
        >
          <span className={`cs-dot ${serverOnline ? 'cs-dot-ok' : booting ? 'cs-dot-warn' : 'cs-dot-bad'}`} />
          {serverOnline ? <><Cpu size={14} />{deviceText}</> : booting ? '后端启动中…' : '后端离线'}
        </button>

        <div className="cs-winbtns">
          <button className="cs-winbtn" onClick={() => window.studio?.win.minimize()} aria-label="最小化"><Minus size={16} /></button>
          <button className="cs-winbtn" onClick={() => window.studio?.win.maximize()} aria-label="最大化">
            {maximized ? <Minimize2Icon /> : <Square size={13} />}
          </button>
          <button className="cs-winbtn close" onClick={() => window.studio?.win.close()} aria-label="关闭"><X size={18} /></button>
        </div>
      </div>
    </div>
  );
}

function Minimize2Icon() {
  return (
    <svg width="13" height="13" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect x="1.5" y="3.5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <path d="M3.5 3.5v-1a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}
