import { describe, expect, it } from 'vitest';
import { tokenColor } from './palette';

describe('tokenColor', () => {
  it.each([
    ['light', '#005CC5', '#005cc5'],
    ['dark', '#79B8FF', '#79b8ff'],
    ['light', '#e36209', '#bc4c00'],
    ['light', '#fafbfc', '#24292e'],
    ['light', '#F6F8FA', '#24292e'],
    ['dark', '#6a737d', '#959da5'],
    ['dark', '#24292E', '#e1e4e8'],
    ['dark', '#2f363d', '#e1e4e8'],
    ['light', '#6a737d', '#6a737d'],
    ['dark', '#e36209', '#e36209'],
    ['light', '#24292e', '#24292e'],
  ] as const)('%s %s -> %s', (theme, color, expected) => {
    expect(tokenColor(theme, color)).toBe(expected);
  });

  it.each([
    ['undefined', undefined],
    ['a short hex', '#fff'],
    ['a hex with alpha', '#24292e80'],
    ['a named colour', 'red'],
    ['a CSS injection', '#000000;background:url(x)'],
    ['a leading space', ' #000000'],
    ['a trailing newline', '#000000\n'],
    ['a non-hex digit', '#00000g'],
    ['a variable', 'var(--x)'],
  ] as const)('drops %s', (_name, color) => {
    expect(tokenColor('dark', color)).toBeUndefined();
    expect(tokenColor('light', color)).toBeUndefined();
  });
});
