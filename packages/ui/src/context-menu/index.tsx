import { memo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Popover, Dialog } from 'react-aria-components';
import type { ReactNode } from 'react';
import * as styles from './styles.css';

type ContextMenuPosition = {
  readonly x: number;
  readonly y: number;
};

type ContextMenuProps = {
  readonly position: ContextMenuPosition | null;
  readonly onClose: () => void;
  readonly children: ReactNode;
};

type ContextMenuBodyProps = {
  readonly position: ContextMenuPosition;
  readonly onClose: () => void;
  readonly children: ReactNode;
};

const ContextMenuBody = ({ position, onClose, children }: ContextMenuBodyProps): React.JSX.Element => {
  const triggerRef = useRef<HTMLDivElement>(null);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (open) return;
      onClose();
    },
    [onClose],
  );

  // The `style` prop is banned (react/forbid-dom-props), so the runtime position goes in as CSS variables from the ref.
  // A ref callback runs before the sibling Popover's layout effects, so the Popover measures the placed trigger.
  const attachTrigger = useCallback(
    (element: HTMLDivElement | null) => {
      triggerRef.current = element;
      element?.style.setProperty('--ctx-top', `${position.y}px`);
      element?.style.setProperty('--ctx-left', `${position.x}px`);
    },
    [position],
  );

  return (
    <>
      {createPortal(<div ref={attachTrigger} aria-hidden className={styles.virtualTrigger} />, document.body)}
      <Popover triggerRef={triggerRef} isOpen onOpenChange={handleOpenChange} placement="bottom start" className={styles.popover}>
        <Dialog className={styles.menu} aria-label="Context menu">
          {children}
        </Dialog>
      </Popover>
    </>
  );
};

export const ContextMenu = memo(({ position, onClose, children }: ContextMenuProps): React.JSX.Element | null => {
  if (position === null) return null;
  const bodyKey = `${position.x}:${position.y}`;
  return (
    <ContextMenuBody key={bodyKey} position={position} onClose={onClose}>
      {children}
    </ContextMenuBody>
  );
});

ContextMenu.displayName = 'ContextMenu';

// --- Menu Item ---

type ContextMenuItemProps = {
  readonly label: string;
  readonly danger?: boolean;
  readonly onAction: () => void;
};

export const ContextMenuItem = memo(({ label, danger, onAction }: ContextMenuItemProps): React.JSX.Element => {
  const handleClick = useCallback(() => {
    onAction();
  }, [onAction]);

  return (
    <button className={styles.item} role="menuitem" data-danger={danger === true || undefined} onClick={handleClick}>
      {label}
    </button>
  );
});

ContextMenuItem.displayName = 'ContextMenuItem';
