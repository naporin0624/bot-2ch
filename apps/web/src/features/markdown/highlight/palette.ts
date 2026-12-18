export type ThemeVariant = 'light' | 'dark';

const HEX = /^#[0-9a-f]{6}$/;

// Theme colours under 4.5:1 on the code block (contrast.test.ts), swapped for the nearest GitHub colour that passes.
// The near-background ones are foregrounds of rules that also set a background, which is never rendered.
const LIGHT_OVERRIDES: ReadonlyMap<string, string> = new Map([
  ['#e36209', '#bc4c00'],
  ['#fafbfc', '#24292e'],
  ['#f6f8fa', '#24292e'],
]);

const DARK_OVERRIDES: ReadonlyMap<string, string> = new Map([
  ['#6a737d', '#959da5'],
  ['#24292e', '#e1e4e8'],
  ['#2f363d', '#e1e4e8'],
]);

const overridesOf = (variant: ThemeVariant): ReadonlyMap<string, string> => {
  switch (variant) {
    case 'light':
      return LIGHT_OVERRIDES;
    case 'dark':
      return DARK_OVERRIDES;
    default: {
      const _exhaustive: never = variant;
      return _exhaustive;
    }
  }
};

/** A theme's token colour as it may go into a `style` value: `#rrggbb` only (anything else is dropped), made AA. */
export const tokenColor = (variant: ThemeVariant, color: string | undefined): string | undefined => {
  const normalized = color?.toLowerCase() ?? '';
  if (!HEX.test(normalized)) return undefined;
  return overridesOf(variant).get(normalized) ?? normalized;
};
