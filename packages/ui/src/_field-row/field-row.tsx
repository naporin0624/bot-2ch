import type { ReactNode } from 'react';
import * as styles from './styles.css';

// Label row shared by the form fields; inlined from Genovese's param-row without its VJ readout.
export type FieldRowProps = {
  readonly label: string;
  readonly modified: boolean;
  /** Called on a double-click on the label. */
  readonly onReset?: () => void;
  readonly hideLabel?: boolean;
  readonly labelElement: 'div' | 'span';
  readonly children: ReactNode;
};

export const FieldRow = ({ label, modified, onReset, hideLabel, labelElement: Label, children }: FieldRowProps): React.JSX.Element => (
  <div className={styles.fieldRow}>
    {hideLabel !== true && (
      <Label className={styles.fieldLabel} onDoubleClick={onReset} data-modified={modified || undefined}>
        <span>{label}</span>
      </Label>
    )}
    {children}
  </div>
);
