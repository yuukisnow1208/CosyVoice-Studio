import { useState } from 'react';
import { ArrowLeft, ExternalLink, X } from 'lucide-react';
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

/** 对外服务 as a sub-page of 合成: horizontal pill navigation on top, the
 *  selected section's form directly below, and one shared master switch. */
export function ServiceSubpage({ tab, onTab, onBack }: {
  tab: SecId;
  onTab: (id: SecId) => void;
  onBack: () => void;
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
    <div className="st-wrap st-service">
      <div className="st-service-top">
        <div className="st-service-title">
          <button
            className="cs-iconbtn st-back"
            aria-label="返回合成"
            title="返回合成"
            onClick={onBack}
          >
            <ArrowLeft size={18} />
          </button>
          <h1 className="cs-h1">
            对外服务
            <HelpTip
              label="对外服务：查看说明"
              text="本应用就是一个 TTS 服务端：本机其他程序、局域网设备或公网客户端都可以调用这里的接口。音色与合成参数在「合成」页设定；这里负责把服务安全地开放出去——对外合成接口总开关、本机/局域网地址、API 鉴权、默认音色与接入示例。"
            />
          </h1>
          {hasPanel && (
            <button
              className="cs-ghost sm st-detach"
              onClick={() => void window.studio?.panel.open('stream', tab, { dark: theme === 'dark' })}
            >
              <ExternalLink size={16} />独立窗口
            </button>
          )}
        </div>

        <PillTabs tabs={SERVICE_TABS} active={tab} onChange={onTab} ariaLabel="对外服务设置" />
      </div>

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
          <button
            className="cs-iconbtn"
            aria-label="返回合成"
            title="收起对外服务"
            onClick={onBack}
          >
            <X size={18} />
          </button>
        </div>
        <div className="st-service-body no-chain" key={tab}>
          <StreamSectionBody id={tab} />
        </div>
      </section>
    </div>
  );
}
