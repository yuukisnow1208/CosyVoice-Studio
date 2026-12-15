import { useEffect, useRef, useState } from 'react';
import { AudioWaveform, Moon, Sun, Minus, Square, X, ChevronDown, Check, Loader2, Download, Cpu, Globe } from 'lucide-react';
import { useStudio } from '../store';

const MODEL_DIR = 'pretrained_models/Fun-CosyVoice3-0.5B（放入 llm*.pt 即可）';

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

  return (
    <div className="cs-titlebar">
      <div className="cs-brand">
        <span className="cs-logo"><AudioWaveform size={18} /></span>
        <b>CosyVoice</b><span className="cs-brand-sub">Studio</span>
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
            className={`cs-model-pill ${modelSwitching ? 'switching' : ''}`}
            onClick={() => { useStudio.setState({ modelError: null }); setMenuOpen(!menuOpen); }}
            aria-haspopup="listbox" aria-expanded={menuOpen}
            title={inferEngine.startsWith('ov') ? 'OV 引擎使用固定权重，模型不可切换' : '切换推理模型'}
          >
            {modelSwitching
              ? <><Loader2 size={16} className="spin" />切换中…</>
              : <>{current ? current.label : (health?.loaded === false ? '模型未加载' : modelShortLabel(health?.model || ''))}<ChevronDown size={16} /></>}
          </button>
          {menuOpen && (
            <div className="cs-model-menu" role="listbox" aria-label="模型选择">
              {inferEngine.startsWith('ov') ? (
                <div className="cs-model-hint" style={{ borderTop: 0, paddingTop: 0 }}>
                  OV 引擎使用固定的转换权重（CPU / 核显 / NPU），不支持切换 LLM 模型。要更换模型请先在设置页切回 PyTorch 引擎。
                </div>
              ) : models.length === 0 ? (
                <div className="cs-model-hint" style={{ borderTop: 0, paddingTop: 0 }}>
                  未检测到可切换的模型权重：请确认 pretrained_models 目录下有 llm*.pt 文件。
                </div>
              ) : (
                <>
                  {health && !health.loaded && (
                    <div className="cs-model-hint" style={{ color: 'var(--md-primary)', borderTop: 0, paddingTop: 0 }}>
                      模型未加载：选择下方模型即自动加载
                    </div>
                  )}
                  {models.map((m) => (
                    <button
                      key={m.id} role="option" aria-selected={m.id === health?.model}
                      className={`cs-model-item ${m.id === health?.model ? 'active' : ''} ${m.size_gb === 0 ? 'missing' : ''}`}
                      disabled={modelSwitching || m.size_gb === 0}
                      onClick={() => { setMenuOpen(false); void switchModel(m.id); }}
                    >
                      <span className="cs-model-item-name">
                        {m.label}
                        <em className={m.size_gb > 0 ? '' : 'miss'}>{m.size_gb > 0 ? `${m.size_gb.toFixed(2)} GB` : '未安装'}</em>
                      </span>
                      {m.id === health?.model && <Check size={18} />}
                    </button>
                  ))}
                  {modelError && <div className="cs-model-error">{modelError}</div>}
                  <div className="cs-model-hint">
                    <Download size={14} />
                    <span>量化版等自定义权重：放入 {MODEL_DIR}</span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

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
