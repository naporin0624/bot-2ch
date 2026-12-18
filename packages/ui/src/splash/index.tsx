import * as styles from './styles.css';

/** The app icon's three layers stacking up while a window loads. It never suspends, so it can stand as a Suspense fallback. */
export const Splash = (): React.JSX.Element => (
  <div className={styles.root} role="status" aria-label="Loading">
    <span className={styles.announcement}>Loading</span>
    <div className={styles.markRoot}>
      <div className={styles.layer} data-layer="back" />
      <div className={styles.layer} data-layer="middle" />
      <div className={styles.layer} data-layer="front" />
    </div>
    <span className={styles.wordmark} aria-hidden>
      BOT-2CH
    </span>
  </div>
);
