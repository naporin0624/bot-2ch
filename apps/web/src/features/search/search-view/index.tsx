import type { BoardSlug } from '@bot-2ch/domain/model';
import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, memo, useCallback, useMemo } from 'react';
import { Button, Form, Input, Label, SearchField } from 'react-aria-components';
import type { SearchHit } from '../../../server/services/types';
import { useApiClient } from '../../api/api-context';
import { searchQueryOptions } from '../../api/queries';
import { postElementID } from '../../markdown/reply-anchor';
import * as styles from './styles.css';

export type SearchFormProps = {
  readonly query: string;
  readonly onSearch: (query: string) => void;
};

/** The keyword box (design spec §6); submitting changes the URL, which runs the search. */
export const SearchForm = ({ query, onSearch }: SearchFormProps) => {
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const value = new FormData(event.currentTarget).get('q');
      onSearch(typeof value === 'string' ? value.trim() : '');
    },
    [onSearch],
  );
  return (
    <search>
      <Form className={styles.form} onSubmit={handleSubmit}>
        <SearchField className={styles.field} name="q" defaultValue={query} aria-label="Keywords">
          <Label className={styles.label} lang="en">
            Keywords
          </Label>
          <Input className={styles.input} />
        </SearchField>
        <Button className={styles.submit} type="submit" lang="en">
          Search
        </Button>
      </Form>
    </search>
  );
};

const HitItem = memo(({ hit }: { readonly hit: SearchHit }) => {
  const params = useMemo(() => ({ board: hit.board, threadId: hit.threadID }), [hit.board, hit.threadID]);
  return (
    <li className={styles.hit}>
      <article className={styles.hitBody} aria-labelledby={`hit-${hit.threadID}-${hit.no}`}>
        <h2 className={styles.hitTitle} id={`hit-${hit.threadID}-${hit.no}`}>
          <Link className={styles.hitLink} to="/$board/$threadId" params={params} hash={postElementID(hit.no)}>
            {hit.title} &gt;&gt;{hit.no}
          </Link>
        </h2>
        <p className={styles.excerpt}>{hit.excerpt}</p>
      </article>
    </li>
  );
});
HitItem.displayName = 'HitItem';

/** Results of `/search?q=…` (keyword search; M2 adds semantic). */
export const SearchResults = ({ query, board }: { readonly query: string; readonly board?: BoardSlug }) => {
  const client = useApiClient();
  const { data } = useSuspenseQuery(searchQueryOptions(client, query, board));
  return (
    <section className={styles.results} aria-label="Search results">
      {data.length === 0 ? (
        <p className={styles.status} lang="en">
          No results.
        </p>
      ) : null}
      <ol className={styles.hits}>
        {data.map((hit) => (
          <HitItem key={`${hit.threadID}-${hit.no}`} hit={hit} />
        ))}
      </ol>
    </section>
  );
};

export const SearchResultsSkeleton = () => (
  <p className={styles.status} lang="en">
    Searching…
  </p>
);
