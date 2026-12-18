import { memo } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { Button } from 'react-aria-components';
import * as styles from './styles.css';

type DialogProps = {
  readonly isOpen: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly actions: ReactNode;
  readonly children: ReactNode;
};

export const Dialog = memo(({ isOpen, title, onClose, actions, children }: DialogProps): React.JSX.Element | null => {
  if (!isOpen) return null;

  return createPortal(
    <>
      <div className={styles.overlay} onClick={onClose} role="presentation" />
      <div className={styles.root} role="dialog" aria-label={title}>
        <div className={styles.title}>{title}</div>
        {children}
        <div className={styles.actions}>{actions}</div>
      </div>
    </>,
    document.body,
  );
});

Dialog.displayName = 'Dialog';

type DialogButtonProps = {
  readonly variant: 'confirm' | 'cancel';
  readonly onPress: () => void;
  readonly isDisabled?: boolean;
  readonly children: ReactNode;
};

export const DialogButton = memo(
  ({ variant, onPress, isDisabled = false, children }: DialogButtonProps): React.JSX.Element => (
    <Button className={styles.dialogButton({ variant })} onPress={onPress} isDisabled={isDisabled}>
      {children}
    </Button>
  ),
);

DialogButton.displayName = 'DialogButton';
