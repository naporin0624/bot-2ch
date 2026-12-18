import type { Post, PostNo } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { page as browser, server, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { THREAD_ID, thread, visiblePost } from '../../../server/domain.fixture';
import type { ThreadPosts } from '../../../server/services/types';
import '../../../styles.css';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { appendPosts, threadPostsKey, type ThreadPostsData } from '../cache';
import { ThreadView } from './index';

// The real layout (Panda stylesheet, Chromium): the reader's place while posts arrive above it, and the sticky badge.

const lines = (no: number): string => [...Array.from({ length: 1 + (no % 4) }, (_, line) => `post ${no} line ${line}`), ...(no % 5 === 0 && no > 1 ? [`>>${no - 1}`] : [])].join('\n\n');
const post = (no: number): Post => ({
  ...visiblePost,
  no: no as PostNo,
  state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'full', markdown: lines(no), chars: 100 }, attachments: [], replyTo: [] },
});
const page = (nos: readonly number[]): ThreadPosts => ({ thread, posts: nos.map(post), nextAfterNo: null, nextBeforeNo: null });
const range = (from: number, to: number): readonly number[] => Array.from({ length: from - to + 1 }, (_, index) => from - index);

const noPosts = async (): Promise<Response> => new Response(JSON.stringify(page([])), { headers: { 'content-type': 'application/json' } });

const setup = async (newest: number) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data: ThreadPostsData = { pages: [page(range(newest, 1))], pageParams: [{ kind: 'tail' }] };
  queryClient.setQueryData(threadPostsKey(THREAD_ID), data);
  await render(
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={createApiClient(noPosts)}>
        <Suspense>
          <ThreadView threadID={THREAD_ID} />
        </Suspense>
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return queryClient;
};

const arrive = (queryClient: QueryClient, nos: readonly number[]) =>
  queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page(nos))));

/** Replaces a loaded post in the cache, as a deleted signal's pull or an edit of the cache would. */
const replacePost = (queryClient: QueryClient, no: number, next: (post: Post) => Post) =>
  queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) =>
    data === undefined ? data : { ...data, pages: data.pages.map((loaded) => ({ ...loaded, posts: loaded.posts.map((one) => (one.no === no ? next(one) : one)) })) },
  );

const deleted = (one: Post): Post => ({ ...one, state: { kind: 'deleted', deletedAt: 1, reason: 'spam' } });
/** Grows the post in place, as "続きを読む" opening or late content would. */
const grow = (_queryClient: QueryClient, no: number): void => {
  const filler = document.createElement('div');
  filler.style.height = '300px';
  article(no).appendChild(filler);
};

/** Safari on macOS moves focus to links and buttons with Option+Tab (Tab alone skips them unless the user turns it on). */
const SHIFT_TAB = server.browser === 'webkit' && navigator.userAgent.includes('Mac') ? '{Shift>}{Alt>}{Tab}{/Alt}{/Shift}' : '{Shift>}{Tab}{/Shift}';

/** A post wholly above the viewport, a few posts above the one being read. */
const postAbove = (reading: HTMLElement): number => {
  const no = Number(reading.id.replace('res-', '')) + 3;
  expect(article(no).getBoundingClientRect().bottom).toBeLessThan(0);
  return no;
};

const nextFrame = async (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Scrolls instantly and waits for the scroll event to reach the view. */
const scrollToY = async (y: number): Promise<void> => {
  window.scrollTo({ top: y, behavior: 'instant' });
  await nextFrame();
  await nextFrame();
};

const article = (no: number): HTMLElement => {
  const found = document.getElementById(`res-${no}`);
  if (found === null) throw new Error(`res-${no} is not shown`);
  return found;
};

/** The window scrolls by whole pixels: the place is held to within one. */
const expectInPlace = (element: HTMLElement, top: number): void => {
  expect(Math.abs(element.getBoundingClientRect().top - top)).toBeLessThanOrEqual(1);
};

/** The first post whose top is inside the viewport: what the reader is looking at. */
const readingPost = (): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('article[id^="res-"]')].find((element) => element.getBoundingClientRect().top >= 0);
  if (found === undefined) throw new Error('no post in view');
  return found;
};

afterEach(async () => {
  await scrollToY(0);
});

describe('ThreadView in a browser', () => {
  it('turns native scroll anchoring off, so the view alone holds the place', async () => {
    await setup(40);
    expect(getComputedStyle(document.documentElement).overflowAnchor).toBe('none');
  });

  it('keeps what the reader is looking at in place when posts arrive above, and shows the sticky badge', async () => {
    const queryClient = await setup(40);
    await scrollToY(2400);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;

    arrive(queryClient, [41, 42, 43]);
    await expect.element(browser.getByRole('button', { name: '新着 3 件' })).toBeVisible();

    expect(article(43).getBoundingClientRect().bottom).toBeLessThan(0);
    expectInPlace(anchor, before);
    const badge = browser.getByRole('button', { name: '新着 3 件' }).element().getBoundingClientRect();
    expect(badge.top).toBeGreaterThanOrEqual(0);
    expect(badge.bottom).toBeLessThan(120);
  });

  it('holds the place just past the top too (small scrollY)', async () => {
    const queryClient = await setup(40);
    const start = article(40).getBoundingClientRect().top + window.scrollY;
    await scrollToY(start + 80);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;

    arrive(queryClient, [41]);
    await expect.element(browser.getByRole('button', { name: '新着 1 件' })).toBeVisible();

    expectInPlace(anchor, before);
  });

  it('holds the place again for each arrival while the reader stays', async () => {
    const queryClient = await setup(40);
    await scrollToY(1800);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;

    arrive(queryClient, [41]);
    await expect.element(browser.getByRole('button', { name: '新着 1 件' })).toBeVisible();
    arrive(queryClient, [42, 43]);
    await expect.element(browser.getByRole('button', { name: '新着 3 件' })).toBeVisible();

    expectInPlace(anchor, before);
  });

  it('does not drift over many single arrivals', async () => {
    const queryClient = await setup(40);
    await scrollToY(2000);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;

    for (const no of range(50, 41).toReversed()) {
      arrive(queryClient, [no]);
      await expect.element(browser.getByRole('button', { name: `新着 ${no - 40} 件` })).toBeVisible();
    }

    expectInPlace(anchor, before);
  });

  it.each([
    ['replaced by the deleted notice (shrinks)', (queryClient: QueryClient, no: number) => replacePost(queryClient, no, deleted)],
    ['growing in place (read-more opening, late content)', grow],
  ])('keeps what the reader is looking at in place when a post above is %s', async (_case, change) => {
    const queryClient = await setup(40);
    await scrollToY(2400);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;
    const above = postAbove(anchor);
    const height = article(above).getBoundingClientRect().height;

    change(queryClient, above);
    await expect.poll(() => article(above).getBoundingClientRect().height).not.toBe(height);
    await nextFrame();

    expectInPlace(anchor, before);
    expect(browser.getByRole('button', { name: /新着/ }).query()).toBeNull();
  });

  it('shows a new post at the top to a reader who is there', async () => {
    const queryClient = await setup(40);
    await scrollToY(0);

    arrive(queryClient, [41]);
    await expect.element(browser.getByText('post 41 line 0')).toBeVisible();

    const newest = article(41).getBoundingClientRect();
    expect(newest.top).toBeGreaterThanOrEqual(0);
    expect(newest.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(newest.top).toBeLessThan(article(40).getBoundingClientRect().top);
    expect(browser.getByRole('button', { name: /新着/ }).query()).toBeNull();
  });

  it('takes the reader to the top from the badge and focuses the newest post', async () => {
    const queryClient = await setup(40);
    await scrollToY(2400);
    arrive(queryClient, [41, 42]);

    await browser.getByRole('button', { name: '新着 2 件' }).click();

    await expect.poll(() => window.scrollY, { timeout: 5000 }).toBe(0);
    expect(document.activeElement?.id).toBe('res-42');
    expect(browser.getByRole('button', { name: /新着/ }).query()).toBeNull();
  });

  it('reaches the badge with Shift+Tab from where the reader is, then jumps from it', async () => {
    const queryClient = await setup(40);
    await scrollToY(1500);
    arrive(queryClient, [41]);
    const badge = browser.getByRole('button', { name: '新着 1 件' });
    await expect.element(badge).toBeVisible();
    // A reply link on screen: where a keyboard reader would be.
    const reply = [...document.querySelectorAll<HTMLElement>('ol button, ol a[href]')].find((link) => link.getBoundingClientRect().top >= 0);
    expect(reply).toBeInstanceOf(HTMLElement);
    reply?.focus();

    const presses = async (left: number): Promise<number> => {
      if (document.activeElement === badge.element() || left === 0) return left;
      await userEvent.keyboard(SHIFT_TAB);
      await nextFrame();
      return presses(left - 1);
    };
    expect(await presses(30)).toBeGreaterThan(0);

    await userEvent.keyboard('{Enter}');
    await expect.poll(() => window.scrollY, { timeout: 5000 }).toBe(0);
    expect(document.activeElement?.id).toBe('res-41');
  });

  it('reaches the badge from the keyboard before the posts', async () => {
    const queryClient = await setup(40);
    await scrollToY(2400);
    arrive(queryClient, [41]);
    const badge = browser.getByRole('button', { name: '新着 1 件' });
    await expect.element(badge).toBeVisible();

    const focusable = [...document.querySelectorAll<HTMLElement>('button, a[href]')];
    const firstReply = focusable.findIndex((element) => element.closest('ol') !== null);
    const badgeIndex = focusable.indexOf(badge.element() as HTMLElement);
    expect(badgeIndex).toBeGreaterThanOrEqual(0);
    expect(firstReply === -1 || badgeIndex < firstReply).toBe(true);
    expect(badge.element().closest('[aria-live="polite"]')).not.toBeNull();
  });
});
