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

let sentinelTop = -4000;

/** Fires a scroll event with the start sentinel's top at `top` (>= 0: the reader sees the start of the list). */
const scrollTo = (top: number) => {
  sentinelTop = top;
  fireEvent.scroll(window);
};

const windowScrollTo = vi.fn<(options?: ScrollToOptions) => void>();
const windowScrollBy = vi.fn<(options?: ScrollToOptions) => void>();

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

beforeEach(() => {
  window.scrollTo = windowScrollTo as typeof window.scrollTo;
  window.scrollBy = windowScrollBy as typeof window.scrollBy;
  // jsdom has no CSS.escape; react-aria's overlays use it.
  globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
  window.matchMedia = (query: string) => ({ matches: true, media: query }) as MediaQueryList;
  // jsdom has no layout: the start sentinel sits far above the viewport (the reader is down the page) unless a test moves it.
  sentinelTop = -4000;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: sentinelTop, bottom: sentinelTop + 1 }) as DOMRect);
  resized = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  windowScrollTo.mockClear();
  windowScrollBy.mockClear();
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

const append = async (queryClient: QueryClient, ...nos: number[]) =>
  act(async () => {
    queryClient.setQueryData<ThreadPostsData>(threadPostsKey(THREAD_ID), (data) => (data === undefined ? data : appendPosts(data, page(nos.map((no) => post(no))))));
  });

describe('ThreadView', () => {
  it('shows the title and the posts newest first, with a deleted placeholder', () => {
    setup(page([{ ...deletedPost, no: 2 as PostNo }, post(1)]));
    expect(screen.getByRole('heading', { level: 1, name: '雑談スレ' })).toBeTruthy();
    expect(ids()).toEqual(['res-2', 'res-1']);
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

  it('pulls older posts newest first below the oldest loaded one on request', async () => {
    const { fetch } = setup(page([post(52), post(51)]), page([post(50)]));
    fireEvent.click(screen.getByRole('button', { name: '古いレスを読む' }));
    await waitFor(() => expect(ids()).toEqual(['res-52', 'res-51', 'res-50']));
    expect(urlText(fetch.mock.calls[0]?.[0])).toContain('before=51&order=desc');
  });

  it('puts the older button after the list', () => {
    setup(page([post(52), post(51)]));
    const older = screen.getByRole('button', { name: '古いレスを読む' });
    const list = document.querySelector('ol');
    expect(list?.compareDocumentPosition(older)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps focus on the older button while more pages are left', async () => {
    setup(page([post(52), post(51)]), page([post(50)]));
    const older = screen.getByRole('button', { name: '古いレスを読む' });
    older.focus();
    fireEvent.click(older);
    await waitFor(() => expect(ids()).toEqual(['res-52', 'res-51', 'res-50']));
    await waitFor(() => expect(screen.getByRole('button', { name: '古いレスを読む' })).toBeTruthy());
    expect(document.activeElement?.id).not.toBe('res-50');
  });

  it('moves focus to the first post shown below when the last older page takes the button away', async () => {
    setup(page([post(4), post(3)]), page([post(2), post(1)]));
    fireEvent.click(screen.getByRole('button', { name: '古いレスを読む' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '古いレスを読む' })).toBeNull());

    expect(document.activeElement?.id).toBe('res-2');
  });

  it('does not move focus when the older page fails', async () => {
    const { fetch } = setup(page([post(3), post(2)]), page([post(1)]));
    fetch.mockRejectedValueOnce(new Error('down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: '古いレスを読む' }));
    await waitFor(() => expect(error).toHaveBeenCalledWith('[thread] older posts', expect.any(Error)));

    expect(document.activeElement?.id).not.toBe('res-1');
    expect(ids()).toEqual(['res-3', 'res-2']);
  });

  it('has no older button from post 1', () => {
    setup(page([post(1)]));
    expect(screen.queryByRole('button', { name: '古いレスを読む' })).toBeNull();
  });

  it('shows new posts at the top when the reader is there', async () => {
    sentinelTop = 120;
    const { queryClient } = setup(page([post(1)]));
    await append(queryClient, 2);
    await waitFor(() => expect(ids()).toEqual(['res-2', 'res-1']));
    expect(screen.queryByRole('button', { name: /新着/ })).toBeNull();
    expect(windowScrollTo).not.toHaveBeenCalled();
    expect(windowScrollBy).not.toHaveBeenCalled();
  });

  it('counts new posts while the reader is down the page, and takes them to the top on request', async () => {
    const { queryClient } = setup(page([post(1)]));
    await append(queryClient, 2, 3);
    const badge = await screen.findByRole('button', { name: '新着 2 件' });
    expect(windowScrollTo).not.toHaveBeenCalled();
    fireEvent.click(badge);
    expect(windowScrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
    expect(document.activeElement?.id).toBe('res-3');
    expect(screen.queryByRole('button', { name: /新着/ })).toBeNull();
  });

  it('puts the badge before the list in a polite live region', async () => {
    const { queryClient } = setup(page([post(1)]));
    await append(queryClient, 2);
    const badge = await screen.findByRole('button', { name: '新着 1 件' });
    expect(badge.closest('[aria-live="polite"]')).toBeTruthy();
    expect(badge.compareDocumentPosition(document.querySelector('ol') as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('never moves focus when posts arrive', async () => {
    const { queryClient } = setup(page([post(1)]));
    await append(queryClient, 2);
    await waitFor(() => expect(ids()).toEqual(['res-2', 'res-1']));
    expect(document.activeElement).toBe(document.body);
  });

  it('stops counting once the reader scrolls back to the top', async () => {
    const { queryClient } = setup(page([post(1)]));
    await append(queryClient, 2);
    await screen.findByRole('button', { name: '新着 1 件' });
    act(() => scrollTo(40));
    await waitFor(() => expect(screen.queryByRole('button', { name: /新着/ })).toBeNull());
  });

  it('keeps jumping through its own scroll steps, and lets the reader take over', async () => {
    const { queryClient } = setup(page([post(1)]));
    await append(queryClient, 2);
    fireEvent.click(await screen.findByRole('button', { name: '新着 1 件' }));
    act(() => scrollTo(-2000)); // a step of our smooth scroll, short of the top
    await append(queryClient, 3);
    expect(screen.queryByRole('button', { name: /新着/ })).toBeNull();
    fireEvent.wheel(window); // the reader takes over mid-jump
    act(() => scrollTo(-2500));
    await append(queryClient, 4);
    expect(await screen.findByRole('button', { name: '新着 1 件' })).toBeTruthy();
  });

  it('measures again when the list resizes without a scroll event', async () => {
    const { queryClient } = setup(page([post(1)]));
    sentinelTop = 10;
    act(() => {
      for (const callback of resized) callback();
    });
    await append(queryClient, 2);
    expect(screen.queryByRole('button', { name: /新着/ })).toBeNull();
  });

  it('previews a >>N target from the loaded posts', async () => {
    setup(page([post(2, 'see >>1'), post(1, 'first')]));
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
