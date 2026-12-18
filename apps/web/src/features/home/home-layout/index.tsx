import { Link } from '@tanstack/react-router';
import { type Key, useCallback, useId } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { QueryBoundary } from '../../../components/query-boundary';
import type { HotParams } from '../../api/social';
import { HotList, HotListSkeleton } from '../../hot/hot-list';
import { BoardRows, BoardRowsSkeleton } from '../board-rows';
import { homeTabSchema, type HomeTab } from '../home-tab';
import * as styles from './styles.css';

/** The top page's hot block: the 24h ranking, cut short, with the way to /hot. */
export const HOME_HOT: HotParams = { window: '24h', limit: 10 };

const NO_KEYS: readonly unknown[] = [];

const HotBlock = () => {
  const headingID = useId();
  return (
    <section className={styles.block} aria-labelledby={headingID}>
      <h2 className={styles.heading} id={headingID} lang="en">
        Hot (24h)
      </h2>
      <QueryBoundary fallback={<HotListSkeleton />} resetKeys={NO_KEYS}>
        <HotList params={HOME_HOT} label="Most active threads, past 24 hours" />
      </QueryBoundary>
      <Link className={styles.more} to="/hot" lang="en">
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

/** Desktop: boards left, hot right. Mobile: the same blocks as tabs, hot first; the tab lives in the URL. */
export const HomeLayout = ({ tab, onTabChange }: { readonly tab: HomeTab; readonly onTabChange: (tab: HomeTab) => void }) => {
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
        <HotBlock />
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
            <HotBlock />
          </TabPanel>
          <TabPanel id="boards">
            <BoardBlock />
          </TabPanel>
        </Tabs>
      </div>
    </>
  );
};
