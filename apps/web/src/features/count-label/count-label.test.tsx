// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CountLabel } from './index';

afterEach(cleanup);

describe('CountLabel', () => {
  it.each<{ count: number; noun: string; spoken: string }>([
    { count: 0, noun: 'post', spoken: '0 posts' },
    { count: 1, noun: 'thread', spoken: '1 thread' },
    { count: 3, noun: 'thread', spoken: '3 threads' },
  ])('shows ($count) and speaks "$spoken"', ({ count, noun, spoken }) => {
    const { container } = render(<CountLabel count={count} noun={noun} />);

    const shown = container.querySelector('[aria-hidden="true"]');
    const read = container.querySelector('[lang="en"]');
    expect([shown?.textContent, read?.textContent, read?.closest('[aria-hidden="true"]'), container.querySelector('[aria-label]')]).toEqual([`(${count})`, spoken, null, null]);
  });
});
