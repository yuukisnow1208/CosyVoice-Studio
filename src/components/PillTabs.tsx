import type { LucideIcon } from 'lucide-react';
import { useSlidingMark } from '../useSlidingMark';

export interface PillTabItem<T extends string> {
  id: T;
  title: string;
  icon: LucideIcon;
}

export function PillTabs<T extends string>({ tabs, active, onChange, ariaLabel }: {
  tabs: readonly PillTabItem<T>[];
  active: T;
  onChange: (id: T) => void;
  ariaLabel: string;
}) {
  const { rootRef, box, ready } = useSlidingMark<HTMLDivElement>('.st-tab.on', active);

  return (
    <div className="st-tabs" role="tablist" aria-label={ariaLabel} ref={rootRef}>
      {box && (
        <>
          <span
            className={`st-tabs-trail${ready ? ' ready' : ''}`}
            style={{
              width: box.w,
              height: box.h,
              transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
            }}
            aria-hidden="true"
          />
          <span
            className={`st-tabs-mark${ready ? ' ready' : ''}`}
            style={{
              width: box.w,
              height: box.h,
              transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
            }}
            aria-hidden="true"
          />
        </>
      )}
      {tabs.map((t) => {
        const Icon = t.icon;
        const on = t.id === active;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            className={`st-tab${on ? ' on' : ''}`}
            onClick={() => onChange(t.id)}
          >
            <Icon size={16} />
            <span>{t.title}</span>
          </button>
        );
      })}
    </div>
  );
}
