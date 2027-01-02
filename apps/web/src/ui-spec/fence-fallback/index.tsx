import { summarizeUISource } from '@bot-2ch/domain/ui-spec/plain-text';
import { ScrollBox } from '@bot-2ch/ui/scroll-box';
import { type ReactElement, useMemo } from 'react';
import * as styles from './styles.css';

export type FenceFallbackProps = {
  /** The fence's JSON as it was written. */
  readonly source: string;
};

/** A ui fence that could not be drawn: a notice, its one-line summary and its JSON behind a disclosure. */
export const FenceFallback = ({ source }: FenceFallbackProps): ReactElement => {
  const summary = useMemo(() => summarizeUISource(source), [source]);
  return (
    <div role="note" className={styles.root}>
      <p className={styles.notice}>この図は表示できませんでした</p>
      <p className={styles.summary}>{summary}</p>
      <details className={styles.details}>
        <summary className={styles.detailsSummary}>元の spec を見る</summary>
        <ScrollBox as="pre" label="元の spec" className={styles.pre}>
          <code className={styles.code}>{source}</code>
        </ScrollBox>
      </details>
    </div>
  );
};
