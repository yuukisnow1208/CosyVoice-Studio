import { useEffect, useRef, useState } from 'react';
import { AudioWaveform, Moon, Sun, Minus, Square, X, ChevronDown, Check, Loader2, Download, Cpu, Globe, Pause } from 'lucide-react';
import { useStudio } from '../store';
import { isProviderUsable, providerById, providerDefaultVariant, providerName, providerStateText, providerVariantShort } from '../providers';
import { ALI_MODELS, MINIMAX_MODELS } from '../cloud/catalog';
import type { AliModel, MinimaxModel } from '../types';

function modelShortLabel(id: string): string {
  if (id === 'llm.rl.pt') return 'RL';
  if (id === 'llm.pt') return 'Base';
  return id.replace(/^llm[._-]?/, '').replace(/\.(pt|pth|safetensors)$/, '');
}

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
    models, modelSwitching, modelError, switchModel,
    devices, activeDevice, inferEngine,
    engine, localEngine, localEngines, setEngine, setLocalEngine,
    localEngineSaving, localEngineError, setLocalEngineConfig,
    cloud, aliParams, minimaxParams, setAliParams, setMinimaxParams,
    installJob, patchInstall,
  } = useStudio();
  const [maximized, setMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const backendLabel = devices.find((d) => d.id.startsWith('cuda'))?.label.split(' · ')[0] || 'GPU';
  // OV runs across a device plan (llm / flow), e.g. "NPU / GPU.1" — show the
  // real plan instead of the generic CPU badge; the torch path keeps cuda/CPU.
  const ovPlan = inferEngine.startsWith('ov') && activeDevice && activeDevice.toLowerCase() !== 'cpu'
    ? activeDevice.replace(/\s*\/\s*/g, ' · ') : '';
  const deviceText = ovPlan ? `${ovPlan} 就绪`
    : activeDevice === 'cuda' ? `${backendLabel} 就绪` : 'CPU 就绪';
  const booting = !serverOnline && serverPhase === 'starting';
  const offline = !serverOnline && !booting;

  useEffect(() => {
    window.studio?.win.onMaximized(setMaximized);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const current = models.find((m) => m.id === health?.model);
  const cloudActive = engine !== 'local';
  const cloudLabel = engine === 'volc' ? '火山引擎' : engine === 'ali' ? '百炼' : engine === 'minimax' ? 'MiniMax' : '';
  const localProvider = providerById(localEngine);
  const localBuiltin = !!localProvider?.builtin;
  const localExt = !cloudActive && !localBuiltin;
  const localExtLabel = providerName(localEngine);
  const variantField = (localProvider?.param_schema || []).find((f) => f.type === 'variant');
  const localVariant = localEngines.find((e) => e.id === localEngine)?.variant || providerDefaultVariant(localEngine);
  const cosyOv = !cloudActive && localBuiltin && inferEngine.startsWith('ov');
  const pillLabel = cloudActive
    ? `云端 · ${cloudLabel}`
    : cosyOv
      ? 'OpenVINO · 固定模型'
      : localExt
        ? `${localExtLabel} · ${variantField ? providerVariantShort(localEngine, localVariant) : '固定模型'}`
        : (current ? current.label : (health?.loaded === false ? '模型未加载' : modelShortLabel(health?.model || '')));
  const busy = modelSwitching || localEngineSaving;
  const cloudBridge = typeof window !== 'undefined' && !!window.studio?.cloud;

  const pickLocal = async (id: string, variant?: string, model?: string) => {
    setMenuOpen(false);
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
    if (model && !useStudio.getState().inferEngine.startsWith('ov')) {
      if (useStudio.getState().health?.model !== model) await useStudio.getState().switchModel(model);
    }
  };

  const pickCloud = (provider: 'volc' | 'ali' | 'minimax', model?: AliModel | MinimaxModel) => {
    setMenuOpen(false);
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
            onClick={() => { useStudio.setState({ modelError: null, localEngineError: '' }); setMenuOpen(!menuOpen); }}
            aria-haspopup="listbox" aria-expanded={menuOpen}
            title="切换模型"
          >
            {busy ? <><Loader2 size={16} className="spin" />切换中…</> : <>{pillLabel}<ChevronDown size={16} /></>}
          </button>
          {menuOpen && (
            <div className="cs-model-menu" role="listbox" aria-label="模型选择">
              <div className="cs-model-group-title">本地模型</div>

              {models.length === 0 ? (
                <div className="cs-model-item disabled">
                  <span className="cs-model-item-name">CosyVoice3<em>{serverOnline ? '未检测到模型权重' : '后端离线'}</em></span>
                </div>
              ) : models.map((m) => {
                const on = engine === 'local' && localEngine === 'cosyvoice' && health?.model === m.id;
                const blocked = modelSwitching || m.size_gb === 0 || cosyOv;
                return (
                  <button
                    key={m.id}
                    role="option"
                    aria-selected={on}
                    className={`cs-model-item ${on ? 'active' : ''} ${blocked ? 'missing' : ''}`}
                    disabled={blocked}
                    onClick={() => { void pickLocal('cosyvoice', undefined, m.id); }}
                  >
                    <span className="cs-model-item-name">
                      CosyVoice3 · {m.label}
                      <em className={m.size_gb > 0 ? '' : 'miss'}>
                        {cosyOv ? 'OpenVINO 固定模型' : m.size_gb > 0 ? `${m.size_gb.toFixed(2)} GB` : '未安装'}
                      </em>
                    </span>
                    {on && <Check size={18} />}
                  </button>
                );
              })}

              {localEngines.filter((e) => e.id !== 'cosyvoice').map((e) => {
                const ready = isProviderUsable(e.id, e);
                const stateNote = providerStateText(e.id, e)
                  || (e.state === 'loading' ? '加载中' : e.state === 'error' ? '启动失败' : '');
                const pv = providerById(e.id);
                const vf = (pv?.param_schema || []).find((f) => f.type === 'variant');
                const vs = pv?.variants || [];
                const activeVariant = e.variant || providerDefaultVariant(e.id);
                if (vf && vs.length > 1) {
                  return vs.map((v) => {
                    const on = engine === 'local' && localEngine === e.id && activeVariant === v.id;
                    return (
                      <button
                        key={`${e.id}:${v.id}`}
                        role="option"
                        aria-selected={on}
                        className={`cs-model-item ${on ? 'active' : ''} ${ready ? '' : 'missing'}`}
                        disabled={busy || !ready}
                        onClick={() => { void pickLocal(e.id, v.id); }}
                      >
                        <span className="cs-model-item-name">
                          {e.name} · {v.label || v.id}
                          <em className={ready ? '' : 'miss'}>{stateNote || '已安装'}</em>
                        </span>
                        {on && <Check size={18} />}
                      </button>
                    );
                  });
                }
                const on = engine === 'local' && localEngine === e.id;
                return (
                  <button
                    key={e.id}
                    role="option"
                    aria-selected={on}
                    className={`cs-model-item ${on ? 'active' : ''} ${ready ? '' : 'missing'}`}
                    disabled={busy || !ready}
                    onClick={() => {
                      if (on) setMenuOpen(false);
                      else void pickLocal(e.id);
                    }}
                  >
                    <span className="cs-model-item-name">
                      {e.name}
                      <em className={ready ? '' : 'miss'}>{stateNote || '固定模型'}</em>
                    </span>
                    {on && <Check size={18} />}
                  </button>
                );
              })}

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
          onClick={() => useStudio.getState().setView('settings')}
          title="查看后端状态与诊断"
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
