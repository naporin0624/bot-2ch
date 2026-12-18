import { Link } from '@tanstack/react-router';
import { type Key, useCallback, useId } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { QueryBoundary } from '../../../components/query-boundary';
import type { HotParams } from '../../api/social';
import { HotList, HotListSkeleton } from '../../hot/hot-list';
import { BoardRows, BoardRowsSkeleton } from '../board-rows';
import * as styles from './styles.css';

export type HomeTab = 'hot' | 'boards';

/** The top page's 話題 block: the 24h ranking, cut short, with the way to /hot. */
export const HOME_HOT: HotParams = { window: '24h', limit: 10 };

const NO_KEYS: readonly unknown[] = [];

const HotBlock = () => {
  const headingID = useId();
  return (
    <section className={styles.block} aria-labelledby={headingID}>
      <h2 className={styles.heading} id={headingID}>
        話題（24h）
      </h2>
      <QueryBoundary fallback={<HotListSkeleton />} resetKeys={NO_KEYS}>
        <HotList params={HOME_HOT} label="24 時間の勢い順" />
      </QueryBoundary>
      <Link className={styles.more} to="/hot">
        もっと見る →
      </Link>
    </section>
  );
};

const BoardBlock = () => {
  const headingID = useId();
  return (
    <section className={styles.block} aria-labelledby={headingID}>
      <h2 className={styles.heading} id={headingID}>
        板
      </h2>
      <QueryBoundary fallback={<BoardRowsSkeleton />} resetKeys={NO_KEYS}>
        <BoardRows label="板（最近書き込みのあった順）" />
      </QueryBoundary>
    </section>
  );
};

const isHomeTab = (key: Key): key is HomeTab => key === 'hot' || key === 'boards';

/** Desktop: boards left, 話題 right. Mobile: the same blocks as tabs, 話題 first; the tab lives in the URL. */
export const HomeLayout = ({ tab, onTabChange }: { readonly tab: HomeTab; readonly onTabChange: (tab: HomeTab) => void }) => {
  const handleSelection = useCallback(
    (key: Key) => {
      if (isHomeTab(key)) onTabChange(key);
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
          <TabList className={styles.tabList} aria-label="トップの表示">
            <Tab className={styles.tab} id="hot">
              話題
            </Tab>
            <Tab className={styles.tab} id="boards">
              板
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
