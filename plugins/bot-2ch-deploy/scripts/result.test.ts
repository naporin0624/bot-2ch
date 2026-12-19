import { describe, expect, it } from 'vitest';

import { err, fromPromise, fromThrowable, ok } from './result.ts';

describe('result', () => {
  it('wraps values', () => {
    expect(ok(1)).toEqual({ ok: true, value: 1 });
    expect(err('e')).toEqual({ ok: false, error: 'e' });
  });

  it('fromPromise resolves to ok', async () => {
    expect(await fromPromise(Promise.resolve(2), String)).toEqual({ ok: true, value: 2 });
  });

  it('fromPromise maps a rejection to err', async () => {
    expect(await fromPromise(Promise.reject(new Error('x')), String)).toEqual({ ok: false, error: 'Error: x' });
  });

  it('fromThrowable returns ok when nothing throws', () => {
    expect(
      fromThrowable(
        () => JSON.parse('{"a":1}'),
        () => 'bad',
      ),
    ).toEqual({ ok: true, value: { a: 1 } });
  });

  it('fromThrowable maps a throw to err', () => {
    expect(
      fromThrowable(
        () => JSON.parse('{'),
        () => 'bad',
      ),
    ).toEqual({ ok: false, error: 'bad' });
  });
});
