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
import { ThreadView } from './index';

const post = (no: number, markdown = `post ${no}`): Post => ({
  ...visiblePost,
  no: no as PostNo,
  state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'full', markdown, chars: markdown.length }, attachments: [], replyTo: [] },
});
const page = (posts: readonly Post[], current: Thread = thread): ThreadPosts => ({ thread: current, posts, nextAfterNo: null, nextBeforeNo: null });

const ids = () => [...document.querySelectorAll('article[id]')].map((article) => article.id);

let sentinelBottom = 5000;

/** Fires a scroll event after moving the page to `scrollY` with the sentinel's bottom at `bottom`. */
const scrollTo = (scrollY: number, bottom: number) => {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: scrollY });
  sentinelBottom = bottom;
  fireEvent.scroll(window);
};

const scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions) => void>();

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
/** The page grew under the reader (read more, a resize) without a scroll event. */
const grow = (bottom: number) => {
  sentinelBottom = bottom;
  for (const callback of resized) callback();
};

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  // jsdom has no CSS.escape; react-aria's overlays use it.
  globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
  window.matchMedia = (query: string) => ({ matches: true, media: query }) as MediaQueryList;
  // jsdom has no layout: the end sentinel sits far below the viewport unless a test moves it.
  sentinelBottom = 5000;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ bottom: sentinelBottom }) as DOMRect);
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 1000 });
  resized = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  scrollIntoView.mockClear();
  vi.restoreAllMocks();
});

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

/** Colours every line of a block in one token, so a highlighted block has a span inside its code. */
const colouring: CodeHighlighter = { highlight: (source) => source.split('\n').map((content) => [{ content, offset: 0, variants: { dark: { color: '#ffffff' } } }]) };

const setup = (first: ThreadPosts, older?: ThreadPosts) => {
  const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify(older), { headers: { 'content-type': 'application/json' } }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data: ThreadPostsData = { pages: [first], pageParams: [{ kind: 'tail' }] };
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
  return { fetch, queryClient };
};

describe('ThreadView', () => {
  it('shows the title, each post as an article and a deleted placeholder', () => {
    setup(page([post(1), { ...deletedPost, no: 2 as PostNo }]));
    expect(screen.getByRole('heading', { level: 1, name: '雑談スレ' })).toBeTruthy();
    expect(ids()).toEqual(['res-1', 'res-2']);
    expect(screen.getByText('このレスは削除されました')).toBeTruthy();
  });

  it.each<[Thread['state'], string]>([
    [{ kind: 'full' }, 'このスレッドは 1000 を超えました。もう書き込めません。'],
    [{ kind: 'archived' }, 'このスレッドは過去ログです。'],
    [{ kind: 'deleted', deletedAt: 1 }, 'このスレッドは削除されました。'],
  ])('tells the reader the thread is %o', (state, notice) => {
    setup(page([post(1)], { ...thread, state }));
    expect(screen.getByText(notice)).toBeTruthy();
  });

  it('pulls older posts before the first loaded one on request', async () => {
    const { fetch } = setup(page([post(51), post(52)]), page([post(50)]));
    fireEvent.click(screen.getByRole('button', { name: '前のレスを読む' }));
    await waitFor(() => expect(ids()).toEqual(['res-50', 'res-51', 'res-52']));
    expect(urlText(fetch.mock.calls[0]?.[0])).toContain('before=51');
  });

  it('keeps focus on the older button while more pages are left', async () => {
    setup(page([post(51), post(52)]), page([post(50)]));
    const older = screen.getByRole('button', { name: '前のレスを読む' });
    older.focus();
    fireEvent.click(older);
    await waitFor(() => expect(ids()).toEqual(['res-50', 'res-51', 'res-52']));
    await waitFor(() => expect(screen.getByRole('button', { name: '前のレスを読む' })).toBeTruthy());
    expect(document.activeElement?.id).not.toBe('res-50');
  });

  it('moves focus to post 1 when the last older page takes the button away', async () => {
    setup(page([post(2), post(3)]), page([post(1)]));
    fireEvent.click(screen.getByRole('button', { name: '前のレスを読む' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '前のレスを読む' })).toBeNull());

    expect(document.activeElement?.id).toBe('res-1');
  });

  it('does not move focus when the older page fails', async () => {
    const { fetch } = setup(page([post(2), post(3)]), page([post(1)]));
    fetch.mockRejectedValueOnce(new Error('down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: '前のレスを読む' }));
    await waitFor(() => expect(error).toHaveBeenCalledWith('[thread] older posts', expect.any(Error)));

    expect(document.activeElement?.id).not.toBe('res-1');
    expect(ids()).toEqual(['res-2', 'res-3']);
  });

  it('has no older button from post 1', () => {
    setup(page([post(1)]));
    expect(screen.queryByRole('button', { name: '前のレスを読む' })).toBeNull();
  });

  it('counts new posts while the reader is up the page, and jumps to them on request', async () => {
    const { queryClient } = setup(page([post(1)]));
    await act(async () => {
      queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(2), post(3)]))));
    });
    const badge = await screen.findByRole('button', { name: '新着 2 件' });
    expect(scrollIntoView).not.toHaveBeenCalled();
    fireEvent.click(badge);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' });
    expect(document.activeElement?.id).toBe('res-3');
  });

  it('never moves focus when posts arrive', async () => {
    sentinelBottom = 700;
    const { queryClient } = setup(page([post(1)]));
    await act(async () => {
      queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(2)]))));
    });
    await waitFor(() => expect(ids()).toEqual(['res-1', 'res-2']));
    expect(document.activeElement).toBe(document.body);
  });

  it('follows new posts when the reader is at the end', async () => {
    sentinelBottom = 700;
    const { queryClient } = setup(page([post(1)]));
    await act(async () => {
      queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(2)]))));
    });
    await waitFor(() => expect(ids()).toEqual(['res-1', 'res-2']));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /新着/ })).toBeNull();
  });

  it('stops following when the page grows under the reader without a scroll (read more, resize)', async () => {
    const { queryClient } = setup(page([post(1)]));
    scrollTo(4000, 700); // at the end: following
    act(() => grow(1600)); // "続きを読む" pushed the end below the viewport
    await act(async () => {
      queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(2)]))));
    });
    expect(await screen.findByRole('button', { name: '新着 1 件' })).toBeTruthy();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps following when the list grows while our own scroll runs', async () => {
    const { queryClient } = setup(page([post(1)]));
    scrollTo(4000, 700);
    await act(async () => {
      queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(2)]))));
    });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    act(() => grow(900)); // the appended post grew the list before the smooth scroll landed
    scrollTo(4200, 700);
    await act(async () => {
      queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(3)]))));
    });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
  });

  it('stops following after the reader moves up, even mid-scroll, and counts instead', async () => {
    const { queryClient } = setup(page([post(1)]));
    const append = async (no: number) =>
      act(async () => {
        queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page([post(no)]))));
      });
    scrollTo(4000, 700); // the reader reaches the end: following
    await append(2);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    scrollTo(4100, 900); // a smooth-scroll step short of the end does not detach
    scrollTo(4200, 700); // it lands at the sentinel
    await append(3);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    scrollTo(1500, 3000); // a #res-N jump (or the scrollbar) moves the page up: no input event, still detached
    await append(4);
    expect(await screen.findByRole('button', { name: '新着 1 件' })).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('previews a >>N target from the loaded posts', async () => {
    setup(page([post(1, 'first'), post(2, 'see >>1')]));
    fireEvent.click(screen.getByRole('button', { name: '>>1' }));
    const dialog = await screen.findByRole('dialog', { name: 'レス 1' });
    expect(within(dialog).getByText('first')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'レス 1 へ移動' }).getAttribute('href')).toBe('#res-1');
  });

  it('spends one page budget across the posts: once earlier posts use it up, a later post is plain', () => {
    const block = `\`\`\`ts\n${`${'x'.repeat(99)}\n`.repeat(39)}\`\`\``;
    setup(page([1, 2, 3, 4].map((no) => post(no, `${block}\n\n${block}`))));
    const highlighted = [...document.querySelectorAll('article[id]')].map((article) => [...article.querySelectorAll('pre code')].map((code) => code.querySelector('span') !== null));
    expect(highlighted).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [false, false],
    ]);
  });
});
