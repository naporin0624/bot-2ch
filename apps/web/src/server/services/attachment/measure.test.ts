import { describe, expect, it } from 'vitest';
import { measure } from './measure';

describe('measure', () => {
  it.each<{ name: string; read: (head: Uint8Array) => number | undefined; expected: number | undefined }>([
    { name: 'passes a size through', read: (head) => head.length, expected: 3 },
    { name: 'passes no size through', read: () => undefined, expected: undefined },
    {
      name: 'a reader that throws gives no size',
      read: () => {
        throw new RangeError('Maximum call stack size exceeded');
      },
      expected: undefined,
    },
  ])('$name', ({ read, expected }) => {
    expect(measure(read)(new Uint8Array(3))).toBe(expected);
  });
});
