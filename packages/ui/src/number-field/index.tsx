import { memo, useCallback } from 'react';
import type { ChangeEvent } from 'react';
import { FieldRow } from '../_field-row/field-row';
import * as styles from './styles.css';

export type NumberFieldProps = {
  readonly label: string;
  readonly modified: boolean;
  readonly onReset: () => void;
  readonly hideLabel?: boolean;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onChange: (value: number) => void;
};

export const NumberField = memo(({ label, modified, onReset, hideLabel, value, min, max, step, onChange }: NumberFieldProps) => {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const parsed = parseFloat(e.target.value);
      if (Number.isNaN(parsed)) return;
      onChange(parsed);
    },
    [onChange],
  );

  return (
    <FieldRow label={label} modified={modified} onReset={onReset} hideLabel={hideLabel} labelElement="div">
      <input className={styles.root} aria-label={label} type="number" min={min} max={max} step={step} value={value} onChange={handleChange} />
    </FieldRow>
  );
});

NumberField.displayName = 'NumberField';
