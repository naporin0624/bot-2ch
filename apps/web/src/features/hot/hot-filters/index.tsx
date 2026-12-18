import type { HotWindow } from '@bot-2ch/domain/hot';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { SelectField } from '@bot-2ch/ui/select-field';
import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useCallback, useMemo } from 'react';
import { Button, Form, Input, Label, SearchField } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { boardActivityQueryOptions } from '../../api/social';
import { HOT_WINDOW_LABELS } from '../format-rate';
import * as styles from './styles.css';

/** The /hot filters, all in the URL (shareable): what each control changes. */
export type HotSearch = { readonly q?: string; readonly window: HotWindow; readonly board?: BoardSlug };

/** Title keyword; submitting changes the URL, which runs the ranking again. */
export const HotQueryForm = ({ query, onQuery }: { readonly query: string; readonly onQuery: (query: string) => void }) => {
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const value = new FormData(event.currentTarget).get('q');
      onQuery(typeof value === 'string' ? value.trim() : '');
    },
    [onQuery],
  );
  return (
    <search>
      <Form className={styles.form} onSubmit={handleSubmit}>
        <SearchField className={styles.field} name="q" defaultValue={query}>
          <Label className={styles.label}>スレッドのタイトル</Label>
          <Input className={styles.input} />
        </SearchField>
        <Button className={styles.submit} type="submit">
          絞り込む
        </Button>
      </Form>
    </search>
  );
};

const WindowLink = ({ search, window, label }: { readonly search: HotSearch; readonly window: HotWindow; readonly label: string }) => {
  const next = useMemo(() => ({ ...search, window }), [search, window]);
  return (
    <Link className={styles.window} to="/hot" search={next} aria-current={search.window === window ? 'page' : undefined}>
      {label}
    </Link>
  );
};

/** 1h / 24h / 7d as links: each is a shareable URL and keeps the other filters. */
export const HotWindowSwitch = ({ search }: { readonly search: HotSearch }) => (
  <nav className={styles.windows} aria-label="集計する期間">
    {HOT_WINDOW_LABELS.map(({ window, label }) => (
      <WindowLink key={window} search={search} window={window} label={label} />
    ))}
  </nav>
);

const ALL_BOARDS = '';

/** One board or every board; the options come from the board list. */
export const HotBoardFilter = ({ board, onBoard }: { readonly board?: BoardSlug; readonly onBoard: (board: BoardSlug | undefined) => void }) => {
  const client = useApiClient();
  const { data } = useSuspenseQuery(boardActivityQueryOptions(client));
  const options = useMemo(() => [{ id: ALL_BOARDS, label: 'すべての板' }, ...data.map((activity) => ({ id: activity.board.slug, label: activity.board.title }))], [data]);
  const handleChange = useCallback((id: string) => onBoard(id === ALL_BOARDS ? undefined : (id as BoardSlug)), [onBoard]);
  const handleReset = useCallback(() => onBoard(undefined), [onBoard]);
  return <SelectField label="板" selectedKey={board ?? ALL_BOARDS} options={options} onChange={handleChange} modified={board !== undefined} onReset={handleReset} />;
};

export const HotBoardFilterSkeleton = () => <p className={styles.status}>板を読み込み中…</p>;
