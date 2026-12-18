import * as styles from './styles.css';

/** The app icon's three layers stacking up while a window loads. It never suspends, so it can stand as a Suspense fallback. */
export const Splash = (): React.JSX.Element => (
  <output className={styles.root} aria-label="Loading">
    <span className={styles.announcement}>Loading</span>
    <span className={styles.markRoot}>
      <span className={styles.layer} data-layer="back" />
      <span className={styles.layer} data-layer="middle" />
      <span className={styles.layer} data-layer="front" />
    </span>
    <span className={styles.wordmark} aria-hidden>
      BOT-2CH
    </span>
  </output>
);
