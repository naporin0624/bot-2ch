import { ValidationError } from '@bot-2ch/domain/errors';
import type { PostNo } from '@bot-2ch/domain/model';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { REST_WINDOW, toPostWindow } from './post-window';

const no = (n: number) => n as PostNo;
const conflict = err(new ValidationError([{ path: 'window', message: 'give only one of after/until, before, around, tail' }]));

describe('toPostWindow', () => {
  it.each([
    ['nothing reads from the first post', {}, ok({ kind: 'after' })],
    ['after', { after: no(5) }, ok({ kind: 'after', after: no(5) })],
    ['after 0 reads from the first post', { after: 0 }, ok({ kind: 'after' })],
    ['until', { until: no(9) }, ok({ kind: 'after', until: no(9) })],
    ['after and until form a closed range', { after: no(5), until: no(9) }, ok({ kind: 'after', after: no(5), until: no(9) })],
    ['before', { before: no(5) }, ok({ kind: 'before', before: no(5) })],
    ['around', { around: no(5) }, ok({ kind: 'around', around: no(5) })],
    ['tail', { tail: true }, ok({ kind: 'tail' })],
    ['tail: false is no window', { tail: false }, ok({ kind: 'after' })],
    ['tail: false next to before', { tail: false, before: no(2) }, ok({ kind: 'before', before: no(2) })],
    ['after with before conflicts', { after: no(1), before: no(5) }, conflict],
    ['after 0 with tail conflicts', { after: 0, tail: true }, conflict],
    ['until with around conflicts', { until: no(1), around: no(5) }, conflict],
    ['before with around conflicts', { before: no(1), around: no(5) }, conflict],
    ['around with tail conflicts', { around: no(1), tail: true }, conflict],
    ['before with tail conflicts', { before: no(1), tail: true }, conflict],
    ['after with tail conflicts', { after: no(1), tail: true }, conflict],
  ] as const)('%s', (_name, input, expected) => {
    expect(toPostWindow(input, REST_WINDOW)).toStrictEqual(expected);
  });
});
