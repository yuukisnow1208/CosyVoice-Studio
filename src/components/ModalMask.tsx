import type { HTMLAttributes } from 'react';
import { useDialogFocus } from '../useDialogFocus';

/** Overlay backdrop with dialog focus management. */
export function ModalMask({
  onClose, className, children, ...rest
}: HTMLAttributes<HTMLDivElement> & { onClose?: () => void }) {
  const ref = useDialogFocus<HTMLDivElement>(onClose);
  return (
    <div ref={ref} className={className} {...rest}>
      {children}
    </div>
  );
}
