import type { HotSort } from '@bot-2ch/domain/hot';
import { Link } from '@tanstack/react-router';
import { type Key, useCallback, useId, useMemo } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { QueryBoundary } from '../../../components/query-boundary';
import type { HotParams } from '../../api/social';
import { HotList, HotListSkeleton } from '../../hot/hot-list';
import { hotListLabel, sortSearch } from '../../hot/hot-search';
import { HotSortSwitch } from '../../hot/hot-sort-switch';
import { BoardRows, BoardRowsSkeleton } from '../board-rows';
import { homeTabSchema, type HomeTab } from '../home-tab';
import * as styles from './styles.css';

/** The top page's hot block: the 24h list in the chosen order, cut short, with the way to /hot. */
export const homeHot = (sort: HotSort): HotParams => ({ window: '24h', sort, limit: 10 });

const NO_KEYS: readonly unknown[] = [];

type HotBlockProps = { readonly sort: HotSort; readonly onSortChange: (sort: HotSort) => void };

const HotBlock = ({ sort, onSortChange }: HotBlockProps) => {
  const headingID = useId();
  const params = useMemo(() => homeHot(sort), [sort]);
  const more = useMemo(() => ({ sort: sortSearch(sort) }), [sort]);
  const resetKeys = useMemo(() => [sort], [sort]);
  return (
    <section className={styles.block} aria-labelledby={headingID}>
      <div className={styles.headerRoot}>
        <h2 className={styles.heading} id={headingID} lang="en">
          Hot (24h)
        </h2>
        <HotSortSwitch sort={sort} onSort={onSortChange} />
      </div>
      <QueryBoundary fallback={<HotListSkeleton />} resetKeys={resetKeys}>
        <HotList params={params} label={hotListLabel(sort, '24h')} />
      </QueryBoundary>
      <Link className={styles.more} to="/hot" search={more} lang="en">
        More hot threads →
      </Link>
    </section>
  );
};

const BoardBlock = () => {
  const headingID = useId();
  return (
    <section className={styles.block} aria-labelledby={headingID}>
      <h2 className={styles.heading} id={headingID} lang="en">
        Boards
      </h2>
      <QueryBoundary fallback={<BoardRowsSkeleton />} resetKeys={NO_KEYS}>
        <BoardRows label="Boards, most recently active first" />
      </QueryBoundary>
    </section>
  );
};

type HomeLayoutProps = {
  readonly tab: HomeTab;
  readonly onTabChange: (tab: HomeTab) => void;
  readonly sort: HotSort;
  readonly onSortChange: (sort: HotSort) => void;
};

/** Desktop: boards left, hot right. Mobile: the same blocks as tabs, hot first; the tab and the order live in the URL. */
export const HomeLayout = ({ tab, onTabChange, sort, onSortChange }: HomeLayoutProps) => {
  const handleSelection = useCallback(
    (key: Key) => {
      const next = homeTabSchema.safeParse(key);
      if (next.success) onTabChange(next.data);
    },
    [onTabChange],
  );
  return (
    <>
      <div className={styles.wide}>
        <BoardBlock />
        <HotBlock sort={sort} onSortChange={onSortChange} />
      </div>
      <div className={styles.narrow}>
        <Tabs className={styles.tabs} selectedKey={tab} onSelectionChange={handleSelection}>
          <TabList className={styles.tabList} lang="en" aria-label="Top page sections">
            <Tab className={styles.tab} id="hot">
              Hot
            </Tab>
            <Tab className={styles.tab} id="boards">
              Boards
            </Tab>
          </TabList>
          <TabPanel id="hot">
            <HotBlock sort={sort} onSortChange={onSortChange} />
          </TabPanel>
          <TabPanel id="boards">
            <BoardBlock />
          </TabPanel>
        </Tabs>
      </div>
    </>
  );
};
