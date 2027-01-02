import type { Post, PostNo, ShownPost, Thread } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { RouterProvider } from 'react-aria-components';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browser, userEvent, type Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { FakeSocket } from '../../../realtime/fake-socket.fixture';
import { THREAD_ID, thread, visiblePost } from '../../../server/domain.fixture';
import type { ThreadPosts } from '../../../server/services/types';
import '../../../styles.css';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { routerHref, routerNavigate } from '../../route/router-href';
import { appendPosts, threadPostsKey, type ThreadPostsData } from '../cache';
import { TestRouter } from '../router.fixture';
import { ThreadView } from './index';

// The real layout (Panda stylesheet, Chromium and WebKit): following at the end, the reader's place while a gap page
// or a resize changes the height above it, the sticky badge at the bottom, and Latest.

const lines = (no: number): string => [...Array.from({ length: 1 + (no % 4) }, (_, line) => `post ${no} line ${line}`), ...(no % 5 === 0 && no > 1 ? [`>>${no - 1}`] : [])].join('\n\n');
const post = (no: number): Post => ({
  ...visiblePost,
  no: no as PostNo,
  state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'full', markdown: lines(no), chars: 100, textChars: 100 }, attachments: [], replyTo: [], correctedBy: [] },
});
const ofThread = (postCount: number): Thread => ({ ...thread, postCount });
const page = (nos: readonly number[], postCount = Math.max(0, ...nos)): ThreadPosts => ({ thread: ofThread(postCount), posts: nos.map(post), nextAfterNo: null, nextBeforeNo: null });
/** from..to ascending. */
const range = (from: number, to: number): readonly number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);

const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/** The post number of a single-post read (`/posts/<no>`); none for a range read (`/posts?…`). */
const singlePostNo = (url: string): number | undefined => {
  const found = /\/posts\/(\d+)(?:[?#]|$)/.exec(url)?.[1];
  return found === undefined ? undefined : Number(found);
};

const isPost = (read: ThreadPosts | Post): read is Post => !('posts' in read);

/** The app's RouterProvider (routes/__root.tsx) for the links; no route change happens in a thread view. */
const useHref = (href: string): string => routerHref(href, (to) => `/news/abc/${to}`);
const navigate = async (href: string): Promise<void> =>
  routerNavigate(href, async (to) => {
    throw new Error(`unexpected route change to ${to}`);
  });

/**
 * Renders the thread with `pages` loaded (the end is the highest postCount). Reads are routed by URL, not by arrival
 * order: a single-post read (a >>N preview) answers its `Post`, range reads answer the `ThreadPosts` in order.
 */
const setup = async (pages: readonly ThreadPosts[], ...reads: readonly (ThreadPosts | Post)[]) => {
  const posts = reads.filter(isPost);
  let ranges = reads.filter((read): read is ThreadPosts => !isPost(read));
  let rangeReads: readonly string[] = [];
  const fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    // No share host: the publish control stays hidden and takes no range answer.
    if (url.endsWith('/share')) return new Response(JSON.stringify({ error: 'SHARE_UNAVAILABLE' }), { status: 503 });
    if (url.endsWith('/api/viewer')) return json({ admin: false });
    const no = singlePostNo(url);
    if (no !== undefined) {
      const found = posts.find((one) => one.no === no);
      return found === undefined ? new Response(null, { status: 404 }) : json(found);
    }
    rangeReads = [...rangeReads, url];
    const [next = page([])] = ranges;
    ranges = ranges.slice(1);
    return json(next);
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data: ThreadPostsData = { pages: [...pages], pageParams: pages.map(() => ({ kind: 'head' }) as const) };
  queryClient.setQueryData(threadPostsKey(THREAD_ID), data);
  await render(
    <TestRouter>
      <RouterProvider navigate={navigate} useHref={useHref}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={createApiClient(fetch)}>
            <Suspense>
              <ThreadView threadID={THREAD_ID} />
            </Suspense>
          </ApiClientProvider>
        </QueryClientProvider>
      </RouterProvider>
    </TestRouter>,
  );
  return { queryClient, requests: () => rangeReads };
};

const arrive = (queryClient: QueryClient, nos: readonly number[]) =>
  queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page(nos))));

/** Replaces a loaded post in the cache, as a deleted signal's pull would. */
const replacePost = (queryClient: QueryClient, no: number, next: (post: ShownPost) => ShownPost) =>
  queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) =>
    data === undefined ? data : { ...data, pages: data.pages.map((loaded) => ({ ...loaded, posts: loaded.posts.map((one) => (one.no === no ? next(one) : one)) })) },
  );

const deleted = (one: ShownPost): ShownPost => ({ ...one, state: { kind: 'deleted', deletedAt: 1, reason: 'spam' } });
/** Grows the post in place, as "Read more" opening or late content would. */
const grow = (_queryClient: QueryClient, no: number): void => {
  const filler = document.createElement('div');
  filler.style.height = '300px';
  article(no).appendChild(filler);
};

const nextFrame = async (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Scrolls instantly and waits for the scroll event to reach the view. */
const scrollToY = async (y: number): Promise<void> => {
  window.scrollTo({ top: y, behavior: 'instant' });
  await nextFrame();
  await nextFrame();
};

const scrollToBottom = async (): Promise<void> => scrollToY(document.documentElement.scrollHeight);

// WebKit under Playwright sometimes drops a pointer click on the test frame (no pointer event reaches the document).
// Focus + Enter reaches the control directly; the follow automaton reads Enter as a press, like a click.
// preventScroll: press without scrolling to the control (a click would scroll it into view first).
const press = async (control: Locator, { preventScroll = false }: { readonly preventScroll?: boolean } = {}): Promise<void> => {
  await expect.element(control).toBeVisible();
  control.element().focus({ preventScroll });
  await userEvent.keyboard('{Enter}');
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

/** A post wholly above the viewport, a few posts above the one being read. */
const postAbove = (reading: HTMLElement): number => {
  const no = Number(reading.id.replace('res-', '')) - 3;
  expect(article(no).getBoundingClientRect().bottom).toBeLessThan(0);
  return no;
};

const inViewport = (element: HTMLElement): boolean => {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= window.innerHeight;
};

// The vitest server never answers /ws: a real socket stays connecting, and WebKit holds the next file's connection
// behind it (#72). The live view still runs; its room is a socket the test owns.
let dialed: readonly FakeSocket[] = [];

/** Stands in for the global WebSocket; the stream driver only adds listeners and closes. */
class StandInSocket extends FakeSocket {
  constructor(url: string | URL) {
    super(String(url));
    dialed = [...dialed, this];
  }
}

beforeEach(() => {
  dialed = [];
  vi.stubGlobal('WebSocket', StandInSocket);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', window.location.pathname);
  await scrollToY(0);
});

/** The post's top is at the viewport top less its scroll margin (scrollIntoView block start), give or take a pixel. */
const atTop = (no: number): boolean => Math.abs(article(no).getBoundingClientRect().top - Number.parseFloat(getComputedStyle(article(no)).scrollMarginTop)) <= 1;

/** `nos` with post `no` saying `>>ref`. */
const withRef = (loaded: ThreadPosts, no: number, ref: number): ThreadPosts => ({
  ...loaded,
  posts: loaded.posts.map((one) =>
    one.no === no
      ? {
          ...one,
          state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'full', markdown: `see >>${ref}`, chars: 10, textChars: 10 }, attachments: [], replyTo: [], correctedBy: [] },
        }
      : one,
  ),
});

describe('ThreadView in a browser', () => {
  it('dials the thread room through the stand-in socket, never the test server', async () => {
    await setup([page(range(1, 3))]);

    await expect.poll(() => dialed.map((socket) => new URL(socket.url).pathname)).toEqual([`/ws/threads/${THREAD_ID}`]);
  });

  it('shows the reading progress by post number, out of the thread end, across a gap', async () => {
    // Posts 1-40 and 61-80 of 80: the gap 41-60 sits between them.
    await setup([page(range(1, 40), 80), page(range(61, 80), 80)]);
    const progress = browser.getByRole('progressbar', { name: 'Reading progress' });
    await expect.element(progress).toHaveAttribute('aria-valuemax', '80');
    await scrollToBottom();
    await expect.element(progress).toHaveAttribute('aria-valuenow', '80');
    await expect.element(browser.getByText('80 / 80')).toBeVisible();
  });

  it('turns native scroll anchoring off, so the view alone holds the place', async () => {
    await setup([page(range(1, 40))]);
    expect(getComputedStyle(document.documentElement).overflowAnchor).toBe('none');
  });

  it('opens at >>1, oldest first', async () => {
    await setup([page(range(1, 40))]);
    expect(inViewport(article(1))).toBe(true);
    expect(article(1).getBoundingClientRect().top).toBeLessThan(article(2).getBoundingClientRect().top);
  });

  it('follows new posts to the end for a reader who is there', async () => {
    const { queryClient } = await setup([page(range(1, 40))]);
    await scrollToBottom();

    arrive(queryClient, [41, 42, 43]);

    await expect.poll(() => inViewport(article(43)), { timeout: 5000 }).toBe(true);
    expect(browser.getByRole('button', { name: /new post/ }).query()).toBeNull();
  });

  it('keeps a reader above the end where they are and shows the badge stuck to the bottom', async () => {
    const { queryClient } = await setup([page(range(1, 40))]);
    await scrollToY(1200);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;

    arrive(queryClient, [41, 42, 43]);
    const badge = browser.getByRole('button', { name: '3 new posts' });
    await expect.element(badge).toBeVisible();

    expectInPlace(anchor, before);
    const box = badge.element().getBoundingClientRect();
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(box.top).toBeGreaterThan(window.innerHeight - 120);
    // The presses below go in by keyboard: this keeps the pointer covered (the badge's root lets the pointer through).
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(badge.element().contains(hit)).toBe(true);
  });

  it('jumps from the badge to the first unread post and focuses it', async () => {
    const { queryClient } = await setup([page(range(1, 40))]);
    await scrollToY(0);
    arrive(queryClient, [41, 42]);

    await press(browser.getByRole('button', { name: '2 new posts' }));

    await expect.poll(() => Math.abs(article(41).getBoundingClientRect().top) < 80 || inViewport(article(42)), { timeout: 5000 }).toBe(true);
    expect(document.activeElement?.id).toBe('res-41');
    expect(browser.getByRole('button', { name: /new post/ }).query()).toBeNull();
  });

  it('holds the place again once the badge jump has settled (scrollend)', async () => {
    const { queryClient } = await setup([page(range(1, 60))]);
    await scrollToY(0);
    arrive(queryClient, [61, 62]);
    await press(browser.getByRole('button', { name: '2 new posts' }));
    await expect.poll(() => document.activeElement?.id, { timeout: 5000 }).toBe('res-61');
    await expect.poll(() => window.scrollY, { timeout: 5000 }).toBeGreaterThan(1000);
    const settled = async (): Promise<number> => {
      const y = window.scrollY;
      await nextFrame();
      await nextFrame();
      return window.scrollY === y ? y : settled();
    };
    await settled();
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;
    const above = postAbove(anchor);

    grow(queryClient, above);
    await nextFrame();
    await nextFrame();

    expectInPlace(anchor, before);
  });

  it.each([
    ['replaced by the deleted notice (shrinks)', (queryClient: QueryClient, no: number) => replacePost(queryClient, no, deleted)],
    ['growing in place (read-more opening, late content)', grow],
  ])('keeps what the reader is looking at in place when a post above is %s', async (_case, change) => {
    const { queryClient } = await setup([page(range(1, 40))]);
    await scrollToY(1600);
    const anchor = readingPost();
    const before = anchor.getBoundingClientRect().top;
    const above = postAbove(anchor);
    const height = article(above).getBoundingClientRect().height;

    change(queryClient, above);
    await expect.poll(() => article(above).getBoundingClientRect().height).not.toBe(height);
    await nextFrame();

    expectInPlace(anchor, before);
  });

  it('keeps the reader in place when a gap page is read in above them', async () => {
    await setup([page(range(1, 10), 200), page(range(171, 200), 200)], page(range(121, 170), 200));
    await scrollToY(article(185).getBoundingClientRect().top + window.scrollY - 100);
    const anchor = article(185);
    const before = anchor.getBoundingClientRect().top;

    await press(browser.getByRole('button', { name: 'Read 121–170' }), { preventScroll: true });
    await expect.element(browser.getByText('post 121 line 0')).toBeInTheDocument();
    await nextFrame();

    expectInPlace(anchor, before);
  });

  it('keeps the gap marker in place when the reader is at it, so a backward page shows right below it', async () => {
    await setup([page(range(1, 10), 200), page(range(171, 200), 200)], page(range(121, 170), 200));
    const marker = document.querySelector<HTMLElement>('[data-gap]');
    if (marker === null) throw new Error('no gap marker');
    // The marker is the first thing on screen (its top just above the viewport, so no forward read starts by itself).
    await scrollToY(marker.getBoundingClientRect().top + window.scrollY + 20);
    const before = marker.getBoundingClientRect().top;

    await press(browser.getByRole('button', { name: 'Read 121–170' }), { preventScroll: true });
    await expect.element(browser.getByText('post 121 line 0')).toBeInTheDocument();
    await nextFrame();

    expectInPlace(marker, before);
    expect(article(121).getBoundingClientRect().top).toBeGreaterThanOrEqual(marker.getBoundingClientRect().bottom - 1);
    expect(article(121).getBoundingClientRect().top).toBeLessThan(window.innerHeight);
  });

  it('Latest reads the tail of a long thread, then lands on the newest post', async () => {
    await setup([page(range(1, 30), 200)], page(range(151, 200), 200));

    await press(browser.getByRole('button', { name: '最新へ' }));

    await expect.poll(() => document.activeElement?.id, { timeout: 5000 }).toBe('res-200');
    await expect.poll(() => inViewport(article(200)), { timeout: 5000 }).toBe(true);
    expect(browser.getByText('120 posts not loaded: 31–150').query()).not.toBeNull();
  });

  /** Scrolls down in wheel-sized steps, as a reader does, until `done`. */
  const scrollDownUntil = async (done: () => boolean): Promise<void> => {
    if (done() || window.scrollY + window.innerHeight >= document.documentElement.scrollHeight) return;
    await scrollToY(window.scrollY + 300);
    await scrollDownUntil(done);
  };

  it('reads the next page by itself while the reader scrolls down from >>1', async () => {
    await setup([page(range(1, 30), 200)], page(range(31, 80), 200));
    await scrollDownUntil(() => document.getElementById('res-31') !== null);

    await expect.element(browser.getByText('post 31 line 0')).toBeInTheDocument();
    expect(browser.getByText('120 posts not loaded: 81–200').query()).not.toBeNull();
  });

  it('Latest on a long thread reads only the tail: the gap stays, nothing is read forward while it scrolls past', async () => {
    const { requests } = await setup([page(range(1, 50), 400)], page(range(351, 400), 400));

    await press(browser.getByRole('button', { name: '最新へ' }));

    await expect.poll(() => document.activeElement?.id, { timeout: 5000 }).toBe('res-400');
    await expect.poll(() => inViewport(article(400)), { timeout: 8000 }).toBe(true);
    expect(requests().map((url) => new URL(url, 'http://x').search)).toEqual(['?limit=50&max_chars=20000&tail=1&order=desc']);
    expect(browser.getByText('300 posts not loaded: 51–350').query()).not.toBeNull();
  });

  it('moves from >>N to a post not loaded: reads from it, then lands on it and focuses it', async () => {
    const { requests } = await setup([withRef(page(range(1, 50), 400), 3, 200)], post(200), page(range(200, 249), 400));

    await press(browser.getByRole('button', { name: '>>200' }));
    await press(browser.getByRole('link', { name: 'Go to post 200' }));

    await expect.poll(() => document.activeElement?.id, { timeout: 5000 }).toBe('res-200');
    await expect.poll(() => atTop(200), { timeout: 8000 }).toBe(true);
    expect(requests().at(-1)?.split('?')[1]).toBe('limit=50&max_chars=20000&after=199&until=400');
    expect(window.location.hash).toBe('#res-200');
  });

  it('moves from >>N to a loaded post off screen at once and focuses it, without a read', async () => {
    const { requests } = await setup([withRef(page(range(1, 50), 50), 48, 3)]);
    await scrollToBottom();

    await press(browser.getByRole('button', { name: '>>3', exact: true }), { preventScroll: true });
    await press(browser.getByRole('link', { name: 'Go to post 3', exact: true }), { preventScroll: true });

    await expect.poll(() => document.activeElement?.id, { timeout: 5000 }).toBe('res-3');
    await expect.poll(() => atTop(3), { timeout: 8000 }).toBe(true);
    expect(requests()).toEqual([]);
    expect(window.location.hash).toBe('#res-3');
  });

  it('opens at a #res-N link to a post not loaded: reads it, then lands on it and focuses it', async () => {
    window.history.replaceState(null, '', '#res-300');
    const { requests } = await setup([page(range(1, 50), 400)], page(range(300, 349), 400));

    await expect.poll(() => document.activeElement?.id, { timeout: 5000 }).toBe('res-300');
    await expect.poll(() => atTop(300), { timeout: 8000 }).toBe(true);
    expect(requests().map((url) => url.split('?')[1])).toEqual(['limit=50&max_chars=20000&after=299&until=400']);
  });

  it('opens at a #res-N link to a post that has not arrived, in a thread shorter than the screen: lands on it once it comes', async () => {
    window.history.replaceState(null, '', '#res-6');
    const { queryClient } = await setup([page(range(1, 2))]);
    expect(inViewport(article(2))).toBe(true);
    await nextFrame();

    arrive(queryClient, range(3, 40));

    await expect.poll(() => atTop(6)).toBe(true);
    expect(document.activeElement).toBe(article(6));
  });

  it('reaches Latest from the keyboard at the top of the thread', async () => {
    await setup([page(range(1, 40))]);
    const latest = browser.getByRole('button', { name: '最新へ' }).element();
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard('{Tab}');
    expect([...document.querySelectorAll<HTMLElement>('button, a[href]')][0]).toBe(latest);
  });

  it('keeps Latest as an icon in the bottom corner, in thumb reach and 28 px under a mouse, wherever the reader is', async () => {
    await setup([page(range(1, 40))]);
    const latest = browser.getByRole('button', { name: '最新へ', exact: true }).element();
    expect(latest.querySelector('svg')).not.toBeNull();
    await scrollToY(1500);
    const box = latest.getBoundingClientRect();
    expect(box.width).toBe(28);
    expect(box.height).toBe(28);
    expect(window.innerWidth - box.right).toBeLessThanOrEqual(24);
    expect(window.innerHeight - box.bottom).toBeLessThanOrEqual(24);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
  });

  it('copies a post link from a menu button of at least 24 px, and says so clear of the badge and Latest', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    try {
      const { queryClient } = await setup([page(range(1, 40))]);
      await scrollToY(1200);
      arrive(queryClient, [41, 42, 43]);
      await expect.element(browser.getByRole('button', { name: '3 new posts' })).toBeVisible();
      const post = readingPost();
      const no = Number(post.id.replace('res-', ''));
      const menu = browser.getByRole('button', { name: `レス ${no} の操作` });
      const box = menu.element().getBoundingClientRect();
      const postBox = post.getBoundingClientRect();
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
      expect(box.left).toBeGreaterThanOrEqual(postBox.left);
      expect(box.right).toBeLessThanOrEqual(postBox.right);

      await press(menu, { preventScroll: true });
      await press(browser.getByRole('menuitem', { name: 'このレスのリンクをコピー' }), { preventScroll: true });

      const notice = browser.getByText('コピーしました');
      await expect.element(notice).toBeVisible();
      expect(copied).toEqual([`${window.location.origin}${window.location.pathname}#res-${no}`]);
      const shown = notice.element().getBoundingClientRect();
      for (const name of ['3 new posts', '最新へ']) {
        const other = browser.getByRole('button', { name, exact: true }).element().getBoundingClientRect();
        const overlaps = shown.left < other.right && other.left < shown.right && shown.top < other.bottom && other.top < shown.bottom;
        expect({ name, overlaps }).toEqual({ name, overlaps: false });
      }
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
