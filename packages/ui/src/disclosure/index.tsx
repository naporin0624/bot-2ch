import type { ReactNode } from 'react';
import { Button, Disclosure as AriaDisclosure, DisclosurePanel } from 'react-aria-components';
import * as styles from './styles.css';

type DisclosureProps = {
  readonly title: string;
  readonly defaultExpanded?: boolean;
  /** Set to own the open state; the trigger then only reports through onExpandedChange. */
  readonly isExpanded?: boolean;
  readonly onExpandedChange?: (isExpanded: boolean) => void;
  /** 2 indents the header under an enclosing disclosure; the panel keeps its full width. */
  readonly level: 1 | 2;
  readonly action?: ReactNode;
  readonly children: ReactNode;
};

export const Disclosure = ({ title, defaultExpanded = true, isExpanded, onExpandedChange, level, action, children }: DisclosureProps): React.JSX.Element => (
  <AriaDisclosure defaultExpanded={defaultExpanded} isExpanded={isExpanded} onExpandedChange={onExpandedChange} className={styles.root}>
    <div className={styles.headerRow} data-level={level}>
      <Button slot="trigger" className={styles.trigger}>
        <span className={styles.arrow} />
        {title}
      </Button>
      {action !== undefined && <div className={styles.headerAction}>{action}</div>}
    </div>
    <DisclosurePanel className={styles.panel}>
      <div className={styles.panelInner}>{children}</div>
    </DisclosurePanel>
  </AriaDisclosure>
);
