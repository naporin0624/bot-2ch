import { memo, useCallback } from 'react';
import { Select, SelectValue, Button, Popover, ListBox, ListBoxItem } from 'react-aria-components';
import type { Key } from 'react-aria-components';
import { FieldRow } from '../_field-row/field-row';
import * as styles from './styles.css';

const ChevronDownIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </svg>
);

export type SelectFieldOption = {
  readonly id: string;
  readonly label: string;
};

export type SelectFieldProps = {
  readonly label: string;
  readonly modified: boolean;
  readonly onReset: () => void;
  readonly hideLabel?: boolean;
  readonly selectedKey: string;
  readonly options: readonly SelectFieldOption[];
  readonly onChange: (id: string) => void;
  readonly className?: string;
};

export const SelectField = memo(({ label, modified, onReset, hideLabel, selectedKey, options, onChange, className }: SelectFieldProps) => {
  const handleChange = useCallback(
    (key: Key | null) => {
      if (key === null) return;
      onChange(`${key}`);
    },
    [onChange],
  );

  return (
    <FieldRow label={label} modified={modified} onReset={onReset} hideLabel={hideLabel} labelElement="span">
      <Select selectedKey={selectedKey} onSelectionChange={handleChange} className={className !== undefined ? `${styles.root} ${className}` : styles.root}>
        <Button className={styles.trigger}>
          <SelectValue />
          <ChevronDownIcon />
        </Button>
        <Popover className={styles.popover}>
          <ListBox className={styles.listBox}>
            {options.map((option) => (
              <ListBoxItem key={option.id} id={option.id} className={styles.listBoxItem}>
                {option.label}
              </ListBoxItem>
            ))}
          </ListBox>
        </Popover>
      </Select>
    </FieldRow>
  );
});

SelectField.displayName = 'SelectField';
