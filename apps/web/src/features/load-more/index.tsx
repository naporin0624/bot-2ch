import type { UseSuspenseInfiniteQueryResult } from '@tanstack/react-query';
import { useCallback } from 'react';
import { Button } from 'react-aria-components';
import { refusedWords } from '../api/query-client';
import * as styles from './styles.css';

export type LoadMoreProps = {
  readonly list: Pick<UseSuspenseInfiniteQueryResult, 'hasNextPage' | 'isFetchingNextPage' | 'isFetchNextPageError' | 'error' | 'fetchNextPage'>;
};

/** The button to a list's next page. A failed read leaves the list as it was, so a line over the button says it. */
export const LoadMore = ({ list }: LoadMoreProps) => {
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, error, fetchNextPage } = list;
  const handlePress = useCallback(async () => {
    // Never rejects: the failure is in `error`.
    await fetchNextPage();
  }, [fetchNextPage]);
  if (!hasNextPage) return null;
  return (
    <>
      {isFetchNextPageError && !isFetchingNextPage ? (
        <p role="alert" className={styles.failure}>
          続きを読み込めませんでした。{refusedWords(error)}
        </p>
      ) : null}
      <Button className={styles.more} onPress={handlePress} isPending={isFetchingNextPage} lang="en">
        {isFetchingNextPage ? 'Loading…' : 'More'}
      </Button>
    </>
  );
};
