import { describe, expect, it, vi } from 'vitest';
import { OnceNotCreatedError, fx, once, transition, valueOf } from './once';

describe('once', () => {
  it('creates the value on the first call only, and returns it every time', () => {
    const create = vi.fn<() => object>(() => ({}));
    const get = once(create);
    expect(create).not.toHaveBeenCalled();
    const first = get();
    expect(get()).toBe(first);
    expect(create).toHaveBeenCalledOnce();
  });

  it('keeps a falsy value without creating it again', () => {
    const create = vi.fn<() => number>(() => 0);
    const get = once(create);
    expect([get(), get()]).toEqual([0, 0]);
    expect(create).toHaveBeenCalledOnce();
  });
});

describe('the once automaton', () => {
  it.each([
    ['empty', { kind: 'empty' }, { kind: 'ready', value: 1 }],
    ['ready (a second value is ignored)', { kind: 'ready', value: 2 }, { kind: 'ready', value: 2 }],
  ] as const)('created in %s', (_name, state, expected) => {
    expect(transition<number>(state, { kind: 'created', value: 1 })).toEqual(expected);
  });

  it.each([
    ['empty', { kind: 'empty' }, [{ kind: 'create' }]],
    ['ready', { kind: 'ready', value: 1 }, []],
  ] as const)('fx(%s)', (_name, state, expected) => {
    expect(fx<number>(state)).toEqual(expected);
  });
});

describe('valueOf', () => {
  it('reads a ready slot', () => {
    expect(valueOf({ kind: 'ready', value: 'x' })).toBe('x');
  });

  it('refuses an empty slot', () => {
    expect(() => valueOf({ kind: 'empty' })).toThrow(new OnceNotCreatedError('the once slot was read before its value was created'));
    expect(() => valueOf({ kind: 'empty' })).toThrow(expect.objectContaining({ name: 'OnceNotCreatedError' }));
  });
});
