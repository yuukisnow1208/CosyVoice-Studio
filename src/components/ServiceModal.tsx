import { useState } from 'react';
import { ExternalLink, Server, X } from 'lucide-react';
import { useStudio } from '../store';
import { HelpTip } from './HelpTip';
import { PillTabs } from './PillTabs';
import type { PillTabItem } from './PillTabs';
import { Switch } from './Switch';
import { ALL_IDS, SECTION_META, StreamSectionBody } from './StreamSections';
import type { SecId } from './StreamSections';

const SERVICE_TABS: PillTabItem<SecId>[] = ALL_IDS.map((id) => ({
  id,
  title: SECTION_META[id].title,
  icon: SECTION_META[id].icon,
}));

/** 对外服务 as a modal over 合成: pill navigation, the selected section's
 *  form directly below, and one shared master switch. */
export function ServiceModal({ tab, onTab, onClose }: {
  tab: SecId;
  onTab: (id: SecId) => void;
  onClose: () => void;
}) {
  const { serviceConfig, setServiceConfig, theme } = useStudio();
  const [saving, setSaving] = useState(false);

  const enabled = serviceConfig?.tts_enabled ?? true;
  const hasPanel = typeof window !== 'undefined' && !!window.studio?.panel;
  const meta = SECTION_META[tab];
  const MetaIcon = meta.icon;

  const patch = async (p: { tts_enabled?: boolean }) => {
    setSaving(true);
    await setServiceConfig(p);
    setSaving(false);
  };

  return (
    <div className="ovl-mask dialog-ovl no-chain" onClick={onClose}>
      <div
        className="service-modal"
        role="dialog"
        aria-modal="true"
        aria-label="对外服务"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><Server size={18} /></span>
          <b>对外服务</b>
          <HelpTip
            label="对外服务：查看说明"
            text="本应用就是一个 TTS 服务端：本机其他程序、局域网设备或公网客户端都可以调用这里的接口。音色与合成参数在「合成」页设定；这里负责把服务安全地开放出去——对外合成接口总开关、本机/局域网地址、API 鉴权、默认音色与接入示例。"
          />
          {hasPanel && (
            <button
              className="cs-ghost sm st-detach"
              onClick={() => void window.studio?.panel.open('stream', tab, { dark: theme === 'dark' })}
            >
              <ExternalLink size={16} />独立窗口
            </button>
          )}
          <button className="cs-iconbtn" aria-label="关闭" title="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="service-modal-body no-chain">
          <PillTabs tabs={SERVICE_TABS} active={tab} onChange={onTab} ariaLabel="对外服务设置" />

          <div className={`st-master st-master-sm ${enabled ? 'running' : 'stopped'}`}>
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

          <section className="st-service-card" aria-label={meta.title}>
            <div className="st-service-head">
              <span className="st-tile-icon"><MetaIcon size={20} /></span>
              <b>{meta.title}</b>
              {meta.note && <HelpTip text={meta.note} label={`${meta.title}：查看说明`} />}
            </div>
            <div className="st-service-body no-chain" key={tab}>
              <StreamSectionBody id={tab} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
