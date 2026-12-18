import type { SortOrder } from '@bot-2ch/domain/read-params';

// Small SQL builders for the keyset reads: a condition and the values it binds travel together, so the `?`
// placeholders and the bound values can never fall out of step.

export type Bindable = string | number | null;
export type Fragment = { readonly sql: string; readonly binds: readonly Bindable[] };

export const fragment = (sql: string, ...binds: readonly Bindable[]): Fragment => ({ sql, binds });

/** `a AND b AND …`, skipping the absent ones. */
export const allOf = (parts: readonly (Fragment | undefined)[]): Fragment => {
  const present = parts.filter((part): part is Fragment => part !== undefined);
  return { sql: present.map((part) => `(${part.sql})`).join(' AND '), binds: present.flatMap((part) => part.binds) };
};

/** The SQL keyword of a direction. */
export const sqlDirection = (direction: SortOrder): 'ASC' | 'DESC' => {
  switch (direction) {
    case 'asc':
      return 'ASC';
    case 'desc':
      return 'DESC';
    default: {
      const _exhaustive: never = direction;
      return _exhaustive;
    }
  }
};

const afterIn = (direction: SortOrder): '>' | '<' => {
  switch (direction) {
    case 'asc':
      return '>';
    case 'desc':
      return '<';
    default: {
      const _exhaustive: never = direction;
      return _exhaustive;
    }
  }
};

/** Strictly after the keyset position in the reading direction: `(a, b) > (?, ?)` ascending, `<` descending. */
export const beyond = (columns: string, direction: SortOrder, values: readonly Bindable[]): Fragment => fragment(`(${columns}) ${afterIn(direction)} (${values.map(() => '?').join(', ')})`, ...values);
