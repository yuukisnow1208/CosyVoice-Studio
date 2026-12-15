import { useEffect, useState } from 'react';
import { Pin, PinOff, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useStudio } from '../store';
import { initPanelBridge } from '../panelSync';
import { useDomI18n } from '../i18n';
import { themeStyle } from '../theme';
import { ToneEditor } from './ToneEditor';
import { ALL_IDS, SECTION_META, StreamSectionBody } from './StreamSections';
import type { SecId } from './StreamSections';

export type PanelKind = 'tone' | 'stream';

function PanelFrame({ title, icon: Icon, pinned, onPin, children }: {
  title: string;
  icon: LucideIcon;
  pinned: boolean;
  onPin(): void;
  children: React.ReactNode;
}) {
  return (
    <div className="panel-frame">
      <header className="panel-bar">
        <span className="panel-ico"><Icon size={16} /></span>
        <b>{title}</b>
        <span className="panel-drag" />
        <button
          className={`cs-iconbtn sm panel-pin ${pinned ? 'on' : ''}`}
          aria-label={pinned ? '取消置顶' : '显示在最上方'}
          title={pinned ? '取消置顶' : '显示在最上方'}
          onClick={onPin}
        >
          {pinned ? <PinOff size={16} /> : <Pin size={16} />}
        </button>
        <button
          className="cs-iconbtn sm"
          aria-label="关闭"
          title="关闭"
          onClick={() => void window.studio?.panel.close()}
        >
          <X size={16} />
        </button>
      </header>
      <div className="panel-body no-chain">{children}</div>
    </div>
  );
}

function usePin(): [boolean, () => void] {
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    void window.studio?.panel.state().then((r) => setPinned(!!r.pinned));
  }, []);
  const toggle = () => {
    void window.studio?.panel.setPin(!pinned).then((r) => setPinned(!!r.pinned));
  };
  return [pinned, toggle];
}

function TonePanel() {
  const [pinned, togglePin] = usePin();
  return (
    <PanelFrame title="语气调音" icon={Pin} pinned={pinned} onPin={togglePin}>
      <ToneEditor />
    </PanelFrame>
  );
}

function StreamPanel({ section }: { section?: string }) {
  const bootstrap = useStudio((s) => s.bootstrap);
  const [pinned, togglePin] = usePin();
  const id: SecId = section && (ALL_IDS as string[]).includes(section) ? (section as SecId) : 'api';
  const meta = SECTION_META[id];

  useEffect(() => { void bootstrap(); }, [bootstrap]);

  const changed = () => { void window.studio?.panel.send({ t: 'stream:changed' }); };

  return (
    <PanelFrame title={meta.title} icon={meta.icon} pinned={pinned} onPin={togglePin}>
      <StreamSectionBody id={id} onChanged={changed} />
    </PanelFrame>
  );
}

/** Root of a secondary window (hash `#panel=tone` / `#panel=stream&section=…`). */
export function PanelApp({ kind, section }: { kind: PanelKind; section?: string }) {
  const theme = useStudio((s) => s.theme);
  const lang = useStudio((s) => s.lang);
  useDomI18n(lang);

  useEffect(() => initPanelBridge('panel', kind), [kind]);

  return (
    <div
      id="app"
      data-theme={theme}
      className={`panel-app panel-${kind}`}
      style={themeStyle(theme) as React.CSSProperties}
    >
      {kind === 'tone' ? <TonePanel /> : <StreamPanel section={section} />}
    </div>
  );
}
