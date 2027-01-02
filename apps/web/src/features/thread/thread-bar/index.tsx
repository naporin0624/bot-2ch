import { useCallback, useRef, useSyncExternalStore } from 'react';
import { PublishBadge, PublishFailure, type ShareControl } from '../share-control';
import { ShareButton } from '../share-button';
import { ThreadMenu } from '../thread-menu';
import * as styles from './styles.css';
import { BAR_ID, titlePassed } from './title-passed';

export type ThreadBarProps = {
  readonly title: string;
  /** The public link control; absent where the page cannot publish (the share page). */
  readonly control?: ShareControl;
};

const atTheTop = (): boolean => false;

/** When the ⋯ button goes away with the focus (its own, or its menu's or dialog's), 共有 beside it takes it. */
const useFocusAfterMenu = () => {
  const shareRef = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false);
  const handleFocus = useCallback(() => {
    hadFocus.current = true;
  }, []);
  // A reader who leaves blurs the control; one that is removed tells nobody.
  const handleBlur = useCallback(() => {
    hadFocus.current = false;
  }, []);
  const handleGone = useCallback(() => {
    if (hadFocus.current && document.activeElement === document.body) shareRef.current?.focus({ preventScroll: true });
  }, []);
  return { shareRef, handleFocus, handleBlur, handleGone };
};

/** 公開中, 共有 and the ⋯ menu on a line that stays at the top; it says the title too once the title is under it. */
export const ThreadBar = ({ title, control }: ThreadBarProps) => {
  const passed = useSyncExternalStore(titlePassed.subscribe, titlePassed.getSnapshot, atTheTop);
  const { shareRef, handleFocus, handleBlur, handleGone } = useFocusAfterMenu();
  return (
    <div className={styles.root} id={BAR_ID} data-thread-bar="" data-passed={passed ? '' : undefined}>
      <div className={styles.row}>
        {control === undefined ? null : <PublishBadge state={control.state} isCompact={passed} />}
        <span className={styles.title} data-passed={passed ? '' : undefined} aria-hidden="true">
          {title}
        </span>
        <div className={styles.actions} onFocus={handleFocus} onBlur={handleBlur}>
          <ShareButton buttonRef={shareRef} />
          <ThreadMenu control={control} onGone={handleGone} />
        </div>
      </div>
      {control === undefined ? null : <PublishFailure state={control.state} />}
    </div>
  );
};
