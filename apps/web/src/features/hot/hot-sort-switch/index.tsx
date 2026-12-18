import type { HotSort } from '@bot-2ch/domain/hot';
import { useCallback, useMemo } from 'react';
import { type Key, ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import { sortFromSelection } from '../hot-search';
import * as styles from './styles.css';

/** Hot (勢い) or Latest (the most recent post first): one is always selected; arrow keys move between them. */
export const HotSortSwitch = ({ sort, onSort }: { readonly sort: HotSort; readonly onSort: (sort: HotSort) => void }) => {
  const selectedKeys = useMemo(() => [sort], [sort]);
  const handleChange = useCallback(
    (keys: Set<Key>) => {
      const next = sortFromSelection(keys);
      if (next !== undefined && next !== sort) onSort(next);
    },
    [onSort, sort],
  );
  return (
    <ToggleButtonGroup className={styles.root} selectionMode="single" disallowEmptySelection selectedKeys={selectedKeys} onSelectionChange={handleChange} aria-label="Sort threads by" lang="en">
      <ToggleButton className={styles.option} id="momentum">
        Hot
      </ToggleButton>
      <ToggleButton className={styles.option} id="latest">
        Latest
      </ToggleButton>
    </ToggleButtonGroup>
  );
};
