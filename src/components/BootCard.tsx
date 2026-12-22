import { useEffect, useState } from 'react';
import { useStudio } from '../store';

const RING_R = 16;
const CIRC = 2 * Math.PI * RING_R;

/**
 * Floating "backend is starting" indicator.
 *
 * Python imports torch and loads the model for 15–60 s before /api/health
 * answers. Without this the window just looked offline for a minute straight,
 * which is exactly why "重启后端" felt like the only way to make it work.
 *
 * Deliberately non-blocking (no full-screen mask): the user can keep typing
 * while the ring spins. It only takes over the screen when the boot failed.
 */
export function BootCard() {
  const online = useStudio((s) => s.serverOnline);
  const phase = useStudio((s) => s.serverPhase);
  const since = useStudio((s) => s.serverSince);
  const hint = useStudio((s) => s.serverHint);
  const health = useStudio((s) => s.health);
  const ensureBackend = useStudio((s) => s.ensureBackend);

  const [now, setNow] = useState(() => Date.now());
  const [linger, setLinger] = useState(false);

  const warmup = online ? health?.warmup : undefined;
  const warming = online && warmup === 'loading';
  const warmBad = online && warmup === 'error';
  const starting = !online && phase === 'starting';
  const failed = !online && phase === 'error';
  const visible = starting || failed || warming || warmBad || linger;

  // live seconds counter
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [visible]);

  // hold the “已就绪” state briefly so the card does not blink out
  useEffect(() => {
    if (!online) { setLinger(false); return; }
    if (warming) return;
    setLinger(true);
    const t = setTimeout(() => setLinger(false), 1600);
    return () => clearTimeout(t);
  }, [online, warming]);

  if (!visible) return null;

  const bad = failed || warmBad;
  const ok = online && !warming && !warmBad;
  const elapsed = since && starting ? Math.max(0, Math.round((now - since) / 1000)) : 0;

  const title = warmBad ? '模型预热失败'
    : warming ? '正在预热模型'
    : failed ? '推理服务没能启动'
    : starting ? '正在启动推理服务'
    : '推理服务已就绪';

  const detail = warmBad ? (health?.warmup_error || '模型加载出错，详见后端日志')
    : warming ? '正在把模型载入显存，期间合成会稍等'
    : failed ? (hint || '请重试一次，或在设置页查看后端诊断')
    : starting ? `${hint || '正在初始化推理运行时…'}${elapsed >= 1 ? ` · 已等待 ${elapsed}s` : ''}`
    : '可以开始合成了';

  return (
    <div className={`boot-card ${bad ? 'bad' : ok ? 'ok' : ''}`} role="status" aria-live="polite">
      <div className="boot-ring-wrap">
        <svg className={`boot-ring ${ok || bad ? '' : 'spin'}`} viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
          <circle className="boot-ring-bg" cx="20" cy="20" r={RING_R} />
          <circle
            className={`boot-ring-fg ${bad ? 'bad' : ok ? 'ok' : ''}`}
            cx="20" cy="20" r={RING_R}
            strokeDasharray={ok ? `${CIRC} 0` : `${CIRC * 0.3} ${CIRC * 0.7}`}
            strokeDashoffset={CIRC * 0.25}
          />
        </svg>
        {ok && <span className="boot-mark">✓</span>}
        {bad && <span className="boot-mark bad">!</span>}
      </div>

      <div className="boot-txt">
        <b>{title}</b>
        <span className={bad ? 'bad' : ''}>{detail}</span>
      </div>

      {bad && (
        <div className="boot-actions">
          <button className="cs-primary sm" onClick={() => { void ensureBackend(); }}>重试</button>
          <button className="cs-ghost sm" onClick={() => { void window.studio?.backend.openLog(); }}>打开日志</button>
        </div>
      )}
    </div>
  );
}
