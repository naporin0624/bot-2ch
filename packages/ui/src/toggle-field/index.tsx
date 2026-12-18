import { memo, useCallback } from 'react';
import type { ChangeEvent } from 'react';
import * as styles from './styles.css';

export type ToggleFieldProps = {
  readonly label: string;
  readonly checked: boolean;
  readonly modified: boolean;
  readonly onReset: () => void;
  readonly onChange: (checked: boolean) => void;
};

export const ToggleField = memo(({ label, checked, modified, onReset, onChange }: ToggleFieldProps) => {
  const handleChange = useCallback((e: ChangeEvent<HTMLInputElement>) => onChange(e.target.checked), [onChange]);

  return (
    <div>
      <label className={styles.root} onDoubleClick={onReset} data-modified={modified || undefined}>
        <input type="checkbox" aria-label={label} checked={checked} onChange={handleChange} /> {label}
      </label>
    </div>
  );
});

ToggleField.displayName = 'ToggleField';
