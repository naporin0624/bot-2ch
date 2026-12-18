import { countOf } from '../format';
import * as styles from './styles.css';

/** Shows "(3)" and reads "3 threads": an aria-label on a span has no role to carry it, so the spoken form is hidden text. */
export const CountLabel = ({ count, noun, className }: { readonly count: number; readonly noun: string; readonly className?: string }) => (
  <span className={className}>
    <span aria-hidden="true">({count})</span>
    <span className={styles.spoken} lang="en">
      {countOf(count, noun)}
    </span>
  </span>
);
