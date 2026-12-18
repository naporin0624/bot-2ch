import { describe, it, expect } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { Disclosure } from './index';
import '../_test/styles.css';

const COLLAPSED = 'matrix(0, -1, 1, 0, 0, 0)';
const EXPANDED = 'matrix(1, 0, 0, 1, 0, 0)';

const arrowTransform = (title: string): string => {
  const arrow = page.getByRole('button', { name: title, exact: true }).element().querySelector('span');
  return arrow === null ? '' : getComputedStyle(arrow).transform;
};

describe('Disclosure', () => {
  it('points the arrow of a collapsed disclosure inside an expanded one to the side', async () => {
    await render(
      <Disclosure title="Outer" level={1}>
        <Disclosure title="Inner" level={1} defaultExpanded={false}>
          <span>Content</span>
        </Disclosure>
      </Disclosure>,
    );
    await expect.poll(() => arrowTransform('Outer')).toBe(EXPANDED);
    await expect.poll(() => arrowTransform('Inner')).toBe(COLLAPSED);
  });

  it('indents a level 2 header and leaves its panel as wide as level 1', async () => {
    await render(
      <>
        <Disclosure title="First" level={1}>
          <p>first body</p>
        </Disclosure>
        <Disclosure title="Second" level={2}>
          <p>second body</p>
        </Disclosure>
      </>,
    );
    const left = (title: string): number => page.getByRole('button', { name: title, exact: true }).element().getBoundingClientRect().left;
    const width = (text: string): number => page.getByText(text, { exact: true }).element().getBoundingClientRect().width;
    expect(left('Second')).toBeGreaterThan(left('First'));
    expect(width('second body')).toBe(width('first body'));
  });
});
