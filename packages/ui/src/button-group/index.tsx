import { useCallback } from 'react';
import { ToggleButtonGroup, ToggleButton, type Selection } from 'react-aria-components';
import * as styles from './styles.css';

export type ButtonGroupOption<T> = {
  readonly value: T;
  readonly label: string;
};

export type ButtonGroupProps<T> = {
  readonly options: readonly ButtonGroupOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly isEqual?: (a: T, b: T) => boolean;
  readonly className?: string;
  readonly 'aria-label'?: string;
};

const defaultIsEqual = <T,>(a: T, b: T): boolean => a === b;

export const ButtonGroup = <T,>({ options, value, onChange, isEqual = defaultIsEqual, className, 'aria-label': ariaLabel }: ButtonGroupProps<T>): React.JSX.Element => {
  const matchIndex = options.findIndex((option) => isEqual(option.value, value));
  const selectedKeys = matchIndex === -1 ? new Set<string>() : new Set([`${matchIndex}`]);

  const handleSelectionChange = useCallback(
    (keys: Selection): void => {
      if (keys === 'all') return;
      const [key] = [...keys];
      if (key === undefined) return;
      const option = options[parseInt(`${key}`, 10)];
      if (option === undefined) return;
      onChange(option.value);
    },
    [options, onChange],
  );

  return (
    <ToggleButtonGroup
      className={className !== undefined ? `${styles.group} ${className}` : styles.group}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={selectedKeys}
      onSelectionChange={handleSelectionChange}
      aria-label={ariaLabel}
    >
      {options.map((option, i) => (
        <ToggleButton key={option.label} id={`${i}`} className={styles.button}>
          {option.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
};
