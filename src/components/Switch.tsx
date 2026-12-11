import { Check } from 'lucide-react';

/** M3 switch: 52×32 track, 16px handle that grows to 24px with a check mark. */
export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange(v: boolean): void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`cs-switch ${on ? 'on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <span className="cs-switch-knob">{on && <Check size={14} strokeWidth={3} />}</span>
    </button>
  );
}
