// @vitest-environment jsdom
import type { Post, PostNo, Thread } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID, deletedPost, thread, visiblePost } from '../../../server/domain.fixture';
import type { ThreadPosts } from '../../../server/services/types';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import type { CodeHighlighter } from '../../markdown/highlight/highlighter';
import { CodeHighlighterProvider } from '../../markdown/highlight-context';
import { appendPosts, threadPostsKey, type ThreadPostsData } from '../cache';
import { FakeSocket } from '../../../realtime/fake-socket.fixture';
import { ThreadView } from './index';

const post = (no: number, markdown = `post ${no}`): Post => ({
  ...visiblePost,
  no: no as PostNo,
  state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'full', markdown, chars: markdown.length }, attachments: [], replyTo: [] },
});
const page = (posts: readonly Post[], current: Thread = thread): ThreadPosts => ({ thread: current, posts, nextAfterNo: null, nextBeforeNo: null });

const ids = () => [...document.querySelectorAll('article[id]')].map((article) => article.id);
const gapTexts = () => [...document.querySelectorAll('[data-gap]')].map((gap) => gap.querySelector('p')?.textContent);

/** jsdom has no layout: the end sentinel's bottom, relative to the viewport (innerHeight 768). Far below = reading above. */
let endBottom = 5000;

/** Fires a scroll event with the end sentinel's bottom at `bottom` (<= 768 + 48: the reader sees the end). */
const scrollTo = (bottom: number) => {
  endBottom = bottom;
  fireEvent.scroll(window);
};

const windowScrollBy = vi.fn<(options?: ScrollToOptions) => void>();
const scrolledInto = vi.fn<(id: string, options?: ScrollIntoViewOptions | boolean) => void>();

let resized: readonly (() => void)[] = [];
/** jsdom has no ResizeObserver: this one calls back when a test says the list grew. */
class FakeResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe(): void {
    resized = [...resized, this.callback];
  }
  unobserve(): void {
    this.disconnect();
  }
  disconnect(): void {
    resized = resized.filter((callback) => callback !== this.callback);
  }
}

type Entry = { readonly isIntersecting: boolean; readonly boundingClientRect: { readonly top: number } };
let intersections: readonly ((entries: readonly Entry[]) => void)[] = [];
/** How many times a marker was observed: a new observer reports its first intersection, so it must not be remade per commit. */
let observed = 0;
/** jsdom has no IntersectionObserver: a test says when a gap marker comes into view. */
class FakeIntersectionObserver {
  constructor(private readonly callback: (entries: readonly Entry[]) => void) {}
  observe(): void {
    observed += 1;
    intersections = [...intersections, this.callback];
  }
  disconnect(): void {
    intersections = intersections.filter((callback) => callback !== this.callback);
  }
}
/** The marker's top enters from below (top 900 > innerHeight 768), or shows in the upper half (a commit, the tail side). */
const gapInView = (top = 900) =>
  act(() => {
    for (const callback of intersections) callback([{ isIntersecting: true, boundingClientRect: { top } }]);
  });

beforeEach(() => {
  window.scrollBy = windowScrollBy as typeof window.scrollBy;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element, options?: ScrollIntoViewOptions | boolean) {
    scrolledInto(this.id === '' ? (this === document.querySelector('ol')?.nextElementSibling ? 'end' : 'other') : this.id, options);
  };
  // jsdom has no CSS.escape; react-aria's overlays use it.
  globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
  window.matchMedia = (query: string) => ({ matches: true, media: query }) as MediaQueryList;
  endBottom = 5000;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: endBottom - 1, bottom: endBottom }) as DOMRect);
  resized = [];
  intersections = [];
  observed = 0;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  cleanup();
  windowScrollBy.mockClear();
  scrolledInto.mockClear();
  vi.restoreAllMocks();
});

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

/** Colours every line of a block in one token, so a highlighted block has a span inside its code. */
const colouring: CodeHighlighter = { highlight: (source) => source.split('\n').map((content) => [{ content, offset: 0, variants: { dark: { color: '#ffffff' } } }]) };

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/** Answers range reads with `reads` in order. */
const setup = (first: ThreadPosts, ...reads: ThreadPosts[]) => {
  let left = reads;
  const fetch = vi.fn<ApiFetch>(async () => {
    const [next, ...rest] = left;
    left = rest;
    return json(next);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data: ThreadPostsData = { pages: [first], pageParams: [{ kind: 'head' }] };
  queryClient.setQueryData(threadPostsKey(THREAD_ID), data);
  render(
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={createApiClient(fetch)}>
        <CodeHighlighterProvider highlighter={colouring}>
          <Suspense>
            <ThreadView threadID={THREAD_ID} />
          </Suspense>
        </CodeHighlighterProvider>
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return { fetch, queryClient, urls: () => fetch.mock.calls.map(([input]) => urlText(input)) };
};

/** A pull lands; waits for its commit (the query notifies the view in a batch). */
const append = async (queryClient: QueryClient, ...nos: number[]) => {
  await act(async () => {
    queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) =>
      data === undefined
        ? data
        : appendPosts(
            data,
            page(
              nos.map((no) => post(no)),
              { ...thread, postCount: Math.max(...nos) },
            ),
          ),
    );
  });
  await waitFor(() => expect(ids()).toContain(`res-${Math.max(...nos)}`));
};

const range = (from: number, to: number): readonly Post[] => Array.from({ length: to - from + 1 }, (_, index) => post(from + index));
const ofThread = (postCount: number): Thread => ({ ...thread, postCount });

describe('ThreadView', () => {
  it('shows the title and the posts oldest first, with a deleted placeholder', () => {
    setup(page([post(1), { ...deletedPost, no: 2 as PostNo }], ofThread(2)));
    expect(screen.getByRole('heading', { level: 1, name: '雑談スレ' })).toBeTruthy();
    expect(ids()).toEqual(['res-1', 'res-2']);
    expect(screen.getByText('This post was deleted.')).toBeTruthy();
    expect(gapTexts()).toEqual([]);
  });

  it.each<[Thread['state'], string]>([
    [{ kind: 'full' }, 'This thread reached 1000 posts and is closed.'],
    [{ kind: 'archived' }, 'This thread is archived.'],
    [{ kind: 'deleted', deletedAt: 1 }, 'This thread was deleted.'],
  ])('tells the reader the thread is %o', (state, notice) => {
    setup(page([post(1)], { ...thread, state, postCount: 1 }));
    expect(screen.getByText(notice)).toBeTruthy();
  });

  it('pulls new posts from the thread end the page opened with, not from the last loaded post', async () => {
    let sockets: readonly FakeSocket[] = [];
    vi.stubGlobal(
      'WebSocket',
      class extends FakeSocket {
        constructor(url: string) {
          super(url);
          sockets = [...sockets, this];
        }
      },
    );
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page([], ofThread(200)));
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => sockets[0]?.fire('open'));
    await waitFor(() => expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&after=200`]));
  });

  it('marks the posts after the first page as a gap with a read from either side', () => {
    setup(page([post(1), post(2)], ofThread(200)));
    expect(gapTexts()).toEqual(['198 posts not loaded: 3–200']);
    expect(screen.getByRole('button', { name: 'Read 3–52' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Read 151–200' })).toBeTruthy();
  });

  it('offers one read for a gap that fits a page', () => {
    setup(page([post(1), post(2)], ofThread(9)));
    expect(screen.getByRole('button', { name: 'Read 3–9' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Read / })).toHaveLength(1);
  });

  it('reads the next page forward into the gap, keeping focus on its button while the gap is left', async () => {
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(3, 52), ofThread(200)));
    const forward = screen.getByRole('button', { name: 'Read 3–52' });
    forward.focus();
    fireEvent.click(forward);
    await waitFor(() => expect(gapTexts()).toEqual(['148 posts not loaded: 53–200']));
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&after=2&until=200`]);
    expect(ids().slice(0, 4)).toEqual(['res-1', 'res-2', 'res-3', 'res-4']);
    expect(document.activeElement?.textContent).toBe('Read 53–102');
  });

  it('reads the tail backward from a trailing gap', async () => {
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(151, 200), ofThread(200)));
    fireEvent.click(screen.getByRole('button', { name: 'Read 151–200' }));
    await waitFor(() => expect(gapTexts()).toEqual(['148 posts not loaded: 3–150']));
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]);
    expect(ids().slice(1, 4)).toEqual(['res-2', 'res-151', 'res-152']);
  });

  it('moves focus to the post where the marker was when its read closes the gap', async () => {
    setup(page([post(1), post(2)], ofThread(4)), page([post(3), post(4)], ofThread(4)));
    fireEvent.click(screen.getByRole('button', { name: 'Read 3–4' }));
    await waitFor(() => expect(gapTexts()).toEqual([]));
    expect(document.activeElement?.id).toBe('res-3');
  });

  it('says a read failed, keeps the gap and does not move focus', async () => {
    const { fetch } = setup(page([post(1), post(2)], ofThread(9)));
    fetch.mockRejectedValueOnce(new Error('down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Read 3–9' }));
    expect(await screen.findByText('Could not load. Press again.')).toBeTruthy();
    expect(error).toHaveBeenCalledWith('[thread] range read', expect.any(Error));
    expect(ids()).toEqual(['res-1', 'res-2']);
    expect(document.activeElement).toBe(document.body);
  });

  it('reads forward by itself when the marker comes into view, but not again after a failure', async () => {
    const { fetch, urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(3, 52), ofThread(200)));
    await gapInView();
    await waitFor(() => expect(gapTexts()).toEqual(['148 posts not loaded: 53–200']));
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&after=2&until=200`]);
    fetch.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await gapInView();
    expect(await screen.findByText('Could not load. Press again.')).toBeTruthy();
    await gapInView();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not read on by itself for a marker already on screen (a commit, a hold, coming up from the tail)', async () => {
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(3, 52), ofThread(200)));
    await gapInView(300);
    await act(async () => undefined);
    expect(urls()).toEqual([]);
  });

  it('keeps one observer per marker across reads, so a commit does not start another read', async () => {
    setup(page([post(1), post(2)], ofThread(200)), page(range(3, 52), ofThread(200)));
    const before = observed;
    await gapInView();
    await waitFor(() => expect(gapTexts()).toEqual(['148 posts not loaded: 53–200']));
    expect(observed).toBe(before);
  });

  it('does not read on by itself while Latest reads the tail and scrolls past the marker', async () => {
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(151, 200), ofThread(200)));
    fireEvent.click(screen.getByRole('button', { name: 'Latest' }));
    await gapInView();
    await waitFor(() => expect(document.activeElement?.id).toBe('res-200'));
    await gapInView();
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]);
    expect(gapTexts()).toEqual(['148 posts not loaded: 3–150']);
  });

  it('Latest with the newest post loaded scrolls to the end and focuses it', () => {
    setup(page([post(1), post(2)], ofThread(2)));
    fireEvent.click(screen.getByRole('button', { name: 'Latest' }));
    expect(scrolledInto).toHaveBeenLastCalledWith('end', { block: 'end', behavior: 'auto' });
    expect(document.activeElement?.id).toBe('res-2');
  });

  it('Latest reads the tail first, then scrolls to the end and focuses the newest post', async () => {
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(151, 200), ofThread(200)));
    fireEvent.click(screen.getByRole('button', { name: 'Latest' }));
    expect(scrolledInto).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement?.id).toBe('res-200'));
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]);
    expect(scrolledInto).toHaveBeenLastCalledWith('end', { block: 'end', behavior: 'auto' });
    expect(gapTexts()).toEqual(['148 posts not loaded: 3–150']);
  });

  it('says when Latest could not read the tail', async () => {
    const { fetch } = setup(page([post(1), post(2)], ofThread(200)));
    fetch.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Latest' }));
    expect(await screen.findByText('Could not load the latest posts. Press again.')).toBeTruthy();
    expect(scrolledInto).not.toHaveBeenCalled();
  });

  it('follows new posts at the end when the reader is there', async () => {
    endBottom = 700;
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    await append(queryClient, 2);
    await waitFor(() => expect(ids()).toEqual(['res-1', 'res-2']));
    expect(scrolledInto).toHaveBeenLastCalledWith('end', { block: 'end', behavior: 'auto' });
    expect(screen.queryByRole('button', { name: /new post/ })).toBeNull();
  });

  it('counts new posts while the reader is above the end, and jumps to the first unread on request', async () => {
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    await append(queryClient, 2, 3);
    const badge = await screen.findByRole('button', { name: '2 new posts' });
    expect(scrolledInto).not.toHaveBeenCalled();
    fireEvent.click(badge);
    expect(scrolledInto).toHaveBeenLastCalledWith('res-2', { block: 'start', behavior: 'auto' });
    expect(document.activeElement?.id).toBe('res-2');
    expect(screen.queryByRole('button', { name: /new post/ })).toBeNull();
  });

  it('counts only arrivals, not the posts of a long thread not loaded yet', async () => {
    const { queryClient } = setup(page([post(1), post(2)], ofThread(200)));
    await append(queryClient, 201);
    expect(await screen.findByRole('button', { name: '1 new post' })).toBeTruthy();
    expect(gapTexts()).toEqual(['198 posts not loaded: 3–200']);
    expect(ids()).toEqual(['res-1', 'res-2', 'res-201']);
    expect(document.activeElement).toBe(document.body);
  });

  it('puts the badge after the list in a polite live region', async () => {
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    await append(queryClient, 2);
    const badge = await screen.findByRole('button', { name: '1 new post' });
    expect(badge.closest('[aria-live="polite"]')).toBeTruthy();
    expect((document.querySelector('ol') as Node).compareDocumentPosition(badge)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('never moves focus when posts arrive', async () => {
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    await append(queryClient, 2);
    await waitFor(() => expect(ids()).toEqual(['res-1', 'res-2']));
    expect(document.activeElement).toBe(document.body);
  });

  it('stops counting once the reader scrolls to the end', async () => {
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    await append(queryClient, 2);
    await screen.findByRole('button', { name: '1 new post' });
    act(() => scrollTo(760));
    await waitFor(() => expect(screen.queryByRole('button', { name: /new post/ })).toBeNull());
  });

  it('keeps following through its own scroll steps, and lets the reader take over', async () => {
    endBottom = 700;
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    await append(queryClient, 2);
    act(() => scrollTo(2000)); // a step of our smooth scroll, short of the end
    await append(queryClient, 3);
    expect(screen.queryByRole('button', { name: /new post/ })).toBeNull();
    fireEvent.wheel(window); // the reader takes over mid-scroll
    act(() => scrollTo(1500));
    await append(queryClient, 4);
    expect(await screen.findByRole('button', { name: '1 new post' })).toBeTruthy();
  });

  it('measures again when the list resizes without a scroll event', async () => {
    const { queryClient } = setup(page([post(1)], ofThread(1)));
    endBottom = 700;
    act(() => {
      for (const callback of resized) callback();
    });
    await append(queryClient, 2);
    expect(screen.queryByRole('button', { name: /new post/ })).toBeNull();
  });

  it('previews a >>N target from the loaded posts', async () => {
    setup(page([post(1, 'first'), post(2, 'see >>1')], ofThread(2)));
    fireEvent.click(screen.getByRole('button', { name: '>>1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Post 1' });
    expect(within(dialog).getByText('first')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Go to post 1' }).getAttribute('href')).toBe('#res-1');
  });

  it('moves from >>N to a post not loaded: reads from that post, then scrolls to it and focuses it', async () => {
    const { urls } = setup(page([post(1), post(2, 'see >>150')], ofThread(200)), post(150, 'target') as unknown as ThreadPosts, page(range(150, 199), ofThread(200)));
    fireEvent.click(screen.getByRole('button', { name: '>>150' }));
    const dialog = await screen.findByRole('dialog', { name: 'Post 150' });
    await within(dialog).findByText('target');
    fireEvent.click(within(dialog).getByRole('link', { name: 'Go to post 150' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('res-150'));
    expect(urls().at(-1)).toBe(`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&after=149&until=200`);
    expect(scrolledInto).toHaveBeenLastCalledWith('res-150', { block: 'start', behavior: 'instant' });
    expect(window.location.hash).toBe('#res-150');
    expect(gapTexts()).toEqual(['147 posts not loaded: 3–149', '1 post not loaded: 200']);
  });

  it('moves from >>N to a loaded post at once, without a read', async () => {
    const { urls } = setup(page([post(1, 'first'), post(2, 'see >>1')], ofThread(2)));
    fireEvent.click(screen.getByRole('button', { name: '>>1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Post 1' });
    fireEvent.click(within(dialog).getByRole('link', { name: 'Go to post 1' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('res-1'));
    expect(scrolledInto).toHaveBeenLastCalledWith('res-1', { block: 'start', behavior: 'instant' });
    expect(urls()).toEqual([]);
  });

  it('opens at a #res-N link to a post not loaded: reads it, then scrolls to it and focuses it', async () => {
    window.history.replaceState(null, '', '#res-120');
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(120, 169), ofThread(200)));
    await waitFor(() => expect(document.activeElement?.id).toBe('res-120'));
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&after=119&until=200`]);
    expect(scrolledInto).toHaveBeenLastCalledWith('res-120', { block: 'start', behavior: 'instant' });
  });

  it('opens at a #res-N link to a loaded post without a read', async () => {
    window.history.replaceState(null, '', '#res-2');
    const { urls } = setup(page([post(1), post(2)], ofThread(200)));
    await waitFor(() => expect(document.activeElement?.id).toBe('res-2'));
    expect(urls()).toEqual([]);
  });

  it('ignores a #res-N link past the thread end', async () => {
    window.history.replaceState(null, '', '#res-300');
    const { urls } = setup(page([post(1), post(2)], ofThread(200)));
    await act(async () => undefined);
    expect(urls()).toEqual([]);
    expect(scrolledInto).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it('stops waiting when the jump read fails, and says so', async () => {
    window.history.replaceState(null, '', '#res-120');
    const { fetch } = setup(page([post(1), post(2)], ofThread(200)));
    fetch.mockRejectedValueOnce(new Error('down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await screen.findByText('Could not load post 120.')).toBeTruthy();
    expect(error).toHaveBeenCalledWith('[thread] range read', expect.any(Error));
    expect(scrolledInto).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it('numbers each post by its no in the list, so a gap marker does not shift the positions', () => {
    setup(page([post(1), post(2), post(9)], ofThread(10)));
    const items = [...document.querySelectorAll('ol > li')];
    expect(items.map((item) => [item.getAttribute('aria-posinset'), item.getAttribute('aria-setsize')])).toEqual([
      ['1', '10'],
      ['2', '10'],
      [null, null],
      ['9', '10'],
      [null, null],
    ]);
  });

  it('spends one page budget from the oldest post: once it is used up, later posts are plain', () => {
    const block = `\`\`\`ts\n${`${'x'.repeat(99)}\n`.repeat(39)}\`\`\``;
    setup(
      page(
        [1, 2, 3, 4].map((no) => post(no, `${block}\n\n${block}`)),
        ofThread(4),
      ),
    );
    const highlighted = [...document.querySelectorAll('article[id]')].map((article) => [...article.querySelectorAll('pre code')].map((code) => code.querySelector('span') !== null));
    expect(highlighted).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [false, false],
    ]);
  });
});
