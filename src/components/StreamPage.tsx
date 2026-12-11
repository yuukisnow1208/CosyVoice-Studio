import { useEffect, useRef, useState } from 'react';
import { Globe, X, ExternalLink } from 'lucide-react';
import { useStudio } from '../store';
import { HelpTip } from './HelpTip';
import { Switch } from './Switch';
import { ALL_IDS, SECTION_META, StreamSectionBody } from './StreamSections';
import type { SecId } from './StreamSections';

const modelLabel = (id: string | undefined): string => {
  if (!id) return '模型未加载';
  if (id === 'llm.rl.pt') return 'CosyVoice3 · RL';
  if (id === 'llm.pt') return 'CosyVoice3 · Base';
  return id;
};

/**
 * 对外服务 — the service console.
 *
 * The forms are too tall to expand inside a 1280×800 page without a scrollbar,
 * so every card is a compact summary tile. On desktop a click opens the form in
 * its own window (see electron/main.ts); in a plain browser preview it falls
 * back to a modal with the same body. The master switch stays here because it
 * is the one control that belongs to the page, not to a card.
 */
export function StreamPage() {
  const {
    lastMetrics,
    serviceConfig, setServiceConfig,
    localApiKey, voices, health, inferEngine, theme,
  } = useStudio();

  const [saving, setSaving] = useState(false);
  const [modalSec, setModalSec] = useState<SecId | null>(null);
  const [inlineSec, setInlineSec] = useState<SecId | null>(null);
  const [probe, setProbe] = useState<{ id: SecId; width: number } | null>(null);
  const tilesRef = useRef<HTMLDivElement>(null);

  const cfg = serviceConfig;
  const enabled = cfg?.tts_enabled ?? true;
  const hasPanel = typeof window !== 'undefined' && !!window.studio?.panel;

  const patch = async (p: { tts_enabled?: boolean }) => {
    setSaving(true);
    await setServiceConfig(p);
    setSaving(false);
  };

  // A window is only opened when the form cannot be shown whole in the page.
  // Render it off-screen at the inline width, measure, then choose.
  const openSection = (id: SecId) => {
    if (!hasPanel) { setModalSec(id); return; }
    setProbe({ id, width: tilesRef.current?.clientWidth || 0 });
  };

  useEffect(() => {
    if (!probe) return;
    const el = document.querySelector('.st-measure');
    const need = el ? el.scrollHeight : Number.POSITIVE_INFINITY;
    const room = tilesRef.current?.clientHeight || 0;
    // + header, paddings and the border of the inline card
    if (room >= 96 && need + 96 <= room) setInlineSec(probe.id);
    else void window.studio?.panel.open('stream', probe.id, { dark: theme === 'dark' });
    setProbe(null);
  }, [probe, theme]);

  useEffect(() => {
    if (!modalSec) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setModalSec(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [modalSec]);

  const defaultVoice = cfg?.default_voice_id
    ? voices.find((v) => v.id === cfg.default_voice_id)?.name || cfg.default_voice_id
    : '跟随当前音色';

  const summary: Record<SecId, string> = {
    api: cfg
      ? `${cfg.gen_defaults?.stream ? '流式' : '整段'} · ${cfg.urls.lan || cfg.urls.local}`
      : '等待后端连接…',
    auth: cfg?.auth_enabled
      ? `已启用 · ${localApiKey ? 'Key 已设置' : '还缺 Key'}`
      : '未启用 · 接口对所有人开放',
    service: `${modelLabel(health?.model)}${inferEngine.startsWith('ov') ? ' · OV' : ''} · 默认音色 ${defaultVoice}`,
    examples: 'HTTP 与 WebSocket 调用示例',
    metrics: lastMetrics
      ? `RTF ${lastMetrics.rtf?.toFixed(2) ?? '—'} · 首包 ${lastMetrics.first_ms} ms`
      : '还没有合成记录',
  };

  const modalMeta = modalSec ? SECTION_META[modalSec] : null;
  const inlineMeta = inlineSec ? SECTION_META[inlineSec] : null;
  const InlineIcon = inlineMeta?.icon;

  return (
    <div className="st-wrap st-console">
      <h1 className="cs-h1">
        对外服务
        <HelpTip
          label="对外服务：查看说明"
          text="本应用就是一个 TTS 服务端：本机其他程序、局域网设备或公网客户端都可以调用这里的接口。音色与合成参数在「合成」页设定；这一页只负责把服务安全地开放出去——对外合成接口总开关、本机/局域网地址、API 鉴权、默认音色与接入示例。"
        />
      </h1>

      <div className={`st-master ${enabled ? 'running' : 'stopped'}`}>
        <span className={`st-master-dot ${enabled ? 'ok' : 'off'}`} />
        <div className="st-master-txt">
          <b>对外合成接口</b>
          <span>{enabled
            ? '开放中 · 本机与局域网设备都可以调用'
            : '已关闭外部访问 · 本应用自己的合成不受影响'}</span>
        </div>
        <Switch
          on={enabled}
          disabled={saving}
          label="对外合成接口"
          onChange={(v) => void patch({ tts_enabled: v })}
        />
      </div>

      {inlineSec && inlineMeta && InlineIcon && (
        <div className="st-inline">
          <div className="st-inline-head">
            <span className="st-tile-icon"><InlineIcon size={20} /></span>
            <b>{inlineMeta.title}</b>
            {inlineMeta.note && (
              <HelpTip text={inlineMeta.note} label={`${inlineMeta.title}：查看说明`} />
            )}
            <button className="cs-iconbtn" aria-label="返回概览" title="返回概览" onClick={() => setInlineSec(null)}>
              <X size={18} />
            </button>
          </div>
          <div className="st-inline-body no-chain">
            <StreamSectionBody id={inlineSec} />
          </div>
        </div>
      )}

      {!inlineSec && (
        <div className="st-tiles" ref={tilesRef}>
          {ALL_IDS.map((id) => {
            const meta = SECTION_META[id];
            const Icon = meta.icon;
            return (
              <button key={id} className="st-tile" onClick={() => openSection(id)}>
                <span className="st-tile-icon"><Icon size={20} /></span>
                <span className="st-tile-txt">
                  <b>{meta.title}</b>
                  <span>{summary[id]}</span>
                </span>
                <ExternalLink size={16} className="st-tile-open" />
              </button>
            );
          })}
        </div>
      )}

      {probe && (
        <div className="st-measure" style={probe.width ? { width: probe.width } : undefined} aria-hidden="true">
          <StreamSectionBody id={probe.id} />
        </div>
      )}

      {!hasPanel && (
        <p className="st-console-note">
          桌面版空间足够时直接在本页展开，放不下才另开小窗口；浏览器预览里用弹窗代替。
        </p>
      )}

      {modalSec && modalMeta && (
        <div className="ovl-mask dialog-ovl no-chain" onClick={() => setModalSec(null)}>
          <div
            className="st-panel-card"
            role="dialog"
            aria-modal="true"
            aria-label={modalMeta.title}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="st-panel-head">
              <span className="st-tile-icon"><modalMeta.icon size={20} /></span>
              <b>{modalMeta.title}</b>
              {modalMeta.note && <HelpTip text={modalMeta.note} label={`${modalMeta.title}：查看说明`} />}
              <button className="cs-iconbtn" aria-label="关闭" onClick={() => setModalSec(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="st-panel-body">
              <StreamSectionBody id={modalSec} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
