import { Compass, AudioWaveform, Mic, History, CloudDownload, Settings } from 'lucide-react';
import { useStudio } from '../store';
import { useSlidingMark } from '../useSlidingMark';

const NAV = [
  { id: 'square', label: '声音广场', icon: Compass },
  { id: 'synth', label: '合成', icon: AudioWaveform },
  { id: 'clone', label: '克隆工作台', icon: Mic },
  { id: 'history', label: '合成历史', icon: History },
  { id: 'downloads', label: '下载管理', icon: CloudDownload },
] as const;

/**
 * M3 navigation rail. Five work destinations plus 设置, each a rounded-square
 * indicator plus a 12px label. 对外服务 lives inside 合成 and 详情 lives inside
 * 设置 as sub-pages.
 */
export function Sidebar() {
  const { view, setView } = useStudio();
  const { rootRef, box, ready } = useSlidingMark<HTMLElement>(
    '.cs-nav-item.active .cs-nav-ind',
    view,
  );

  return (
    <aside className="cs-side" ref={rootRef}>
      {box && (
        <>
          <span
            className={`cs-nav-trail${ready ? ' ready' : ''}`}
            style={{
              width: box.w,
              height: box.h,
              transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
            }}
            aria-hidden="true"
          />
          <span
            className={`cs-nav-mark${ready ? ' ready' : ''}`}
            style={{
              width: box.w,
              height: box.h,
              transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
            }}
            aria-hidden="true"
          />
        </>
      )}
      <nav className="cs-nav" aria-label="主导航">
        {NAV.map((n) => (
          <button
            key={n.id}
            className={`cs-nav-item ${view === n.id ? 'active' : ''}`}
            aria-current={view === n.id ? 'page' : undefined}
            aria-label={n.label}
            title={n.label}
            onClick={() => setView(n.id)}
          >
            <span className="cs-nav-ind"><n.icon size={22} /></span>
            <span className="cs-nav-label">{n.label}</span>
          </button>
        ))}
      </nav>

      <div className="cs-side-foot">
        <button
          className={`cs-nav-item ${view === 'settings' ? 'active' : ''}`}
          aria-current={view === 'settings' ? 'page' : undefined}
          aria-label="设置"
          title="设置"
          onClick={() => setView('settings')}
        >
          <span className="cs-nav-ind"><Settings size={22} /></span>
          <span className="cs-nav-label">设置</span>
        </button>
      </div>
    </aside>
  );
}
