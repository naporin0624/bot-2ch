import type { BoardSlug } from '@bot-2ch/domain/model';
import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import { inputLabel, textInput } from '@bot-2ch/ui/field-row';
import { IconButton } from '@bot-2ch/ui/icon-button';
import { SearchIcon } from '@bot-2ch/ui/icons';
import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, memo, useCallback, useMemo } from 'react';
import { Form, Input, Label, SearchField } from 'react-aria-components';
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
        <SearchField className={styles.field} name="q" defaultValue={query}>
          <Label className={inputLabel} lang="en">
            Keywords
          </Label>
          <Input className={textInput} />
        </SearchField>
        <div className={styles.submitRoot}>
          <IconButton size="lg" aria-label="Search" tooltip="Search" type="submit" lang="en">
            <SearchIcon />
          </IconButton>
        </div>
      </Form>
    </search>
  );
};

/** Why a query over the limit found nothing. */
export const QueryTooLong = () => (
  <p role="alert" className={styles.status} lang="en">
    Not searched: keywords can be up to {MAX_QUERY_CHARS} characters long.
  </p>
);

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

/** Results of `/search?q=…` (keyword search; `mode` is for bots). */
export const SearchResults = ({ query, board }: { readonly query: string; readonly board?: BoardSlug }) => {
  const client = useApiClient();
  const {
    data: { hits, searchedFrom },
  } = useSuspenseQuery(searchQueryOptions(client, query, board));
  return (
    <section className={styles.results} aria-label="Search results">
      {hits.length === 0 ? (
        <p className={styles.status} lang="en">
          No results.
        </p>
      ) : null}
      <ol className={styles.hits}>
        {hits.map((hit) => (
          <HitItem key={`${hit.threadID}-${hit.no}`} hit={hit} />
        ))}
      </ol>
      {searchedFrom === undefined ? null : (
        <p className={styles.status} lang="en">
          Older posts were not searched.
        </p>
      )}
    </section>
  );
};

export const SearchResultsSkeleton = () => (
  <p className={styles.status} lang="en">
    Searching…
  </p>
);
