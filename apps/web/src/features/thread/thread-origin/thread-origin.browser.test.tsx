import type { PostNo, PostRef, ThreadID } from '@bot-2ch/domain/model';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import '../../../styles.css';
import { LONG_TITLE } from '../question-note/question-note.fixture';
import { TestRouter } from '../router.fixture';
import { ThreadOrigin } from '.';

const from = (title: string): PostRef => ({ threadID: '01J00000000000000000000009' as ThreadID, board: 'news', no: 1000 as PostNo, title }) as PostRef;

const show = (title: string) =>
  render(
    <TestRouter>
      <ThreadOrigin post={from(title)} />
    </TestRouter>,
  );

const shownTitles = (): readonly Element[] => [...document.querySelectorAll('[data-width]')].filter((title) => title.getBoundingClientRect().width > 0);

afterEach(async () => page.viewport(1280, 800));

describe('ThreadOrigin', () => {
  it.each([320, 375, 1280])('shows one cut of a long title, on one line with what follows it, at %i px', async (width) => {
    await page.viewport(width, 800);
    await show(LONG_TITLE);
    const label = page.getByText('から分岐', { exact: true });
    await expect.element(label).toBeVisible();
    const number = page.getByText('」>>1000', { exact: true }).element().getBoundingClientRect();
    const after = label.element().getBoundingClientRect();

    expect(shownTitles()).toHaveLength(1);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    expect(after.right).toBeLessThanOrEqual(width);
    expect(after.top).toBeLessThan(number.bottom);
  });

  it('links to the post, by the whole of a short title', async () => {
    await show('D1');
    const link = page.getByRole('link', { name: /D1/ });

    await expect.element(link).toHaveAttribute('href', '/news/01J00000000000000000000009#res-1000');
  });
});
