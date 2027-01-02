// @vitest-environment jsdom
import type { Post, PostNo, Thread, Trip } from '@bot-2ch/domain/model';
import type { DigestStatus } from '@bot-2ch/domain/thread-digest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID, deletedPost, thread, visiblePost } from '../../../server/domain.fixture';
import type { ThreadPosts } from '../../../server/services/types';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import { threadDigestQueryOptions } from '../../api/thread-digest';
import type { CodeHighlighter } from '../../markdown/highlight/highlighter';
import { CodeHighlighterProvider } from '../../markdown/highlight-context';
import { appendPosts, threadPostsKey, type ThreadPostsData } from '../cache';
import { FakeSocket } from '../../../realtime/fake-socket.fixture';
import { DEFAULT_VIEW_POLICY, type ViewPolicy, ViewPolicyProvider } from '../../share/view-policy';
import { TestRouter } from '../router.fixture';
import { ThreadView } from './index';

const post = (no: number, markdown = `post ${no}`): Post => ({
  ...visiblePost,
  no: no as PostNo,
  state: {
    kind: 'visible',
    author: { name: '名無し', trip: null },
    body: { kind: 'full', markdown, chars: markdown.length, textChars: markdown.length },
    attachments: [],
    replyTo: [],
    correctedBy: [],
  },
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
const windowScrollTo = vi.fn<(options?: ScrollToOptions) => void>();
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
  window.scrollTo = windowScrollTo as typeof window.scrollTo;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element, options?: ScrollIntoViewOptions | boolean) {
    scrolledInto(this.id === '' ? (this === document.querySelector('ol')?.nextElementSibling ? 'end' : 'other') : this.id, options);
  };
  // jsdom has no CSS.escape; react-aria's overlays use it.
  globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
  window.matchMedia = (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', media: query }) as MediaQueryList;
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
  windowScrollTo.mockClear();
  scrolledInto.mockClear();
  vi.restoreAllMocks();
});

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

/** Colours every line of a block in one token, so a highlighted block has a span inside its code. */
const colouring: CodeHighlighter = { highlight: (source) => source.split('\n').map((content) => [{ content, offset: 0, variants: { dark: { color: '#ffffff' } } }]) };

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const isViewerRead = (input: RequestInfo | URL | undefined): boolean => urlText(input).endsWith('/api/viewer');
const isShareRead = (input: RequestInfo | URL | undefined): boolean => urlText(input).endsWith('/share');

/** No share host: the publish control stays hidden unless a test answers its read. */
const noShareHost = () => new Response(JSON.stringify({ error: 'SHARE_UNAVAILABLE' }), { status: 503, headers: { 'content-type': 'application/json' } });

/** Answers range reads with `reads` in order, under the view policy (the main host's by default); the share and viewer reads apart. */
const renderView = (policy: ViewPolicy, first: ThreadPosts, reads: readonly ThreadPosts[], share: () => Response = noShareHost, digest: DigestStatus | null = null) => {
  let left = reads;
  const fetch = vi.fn<ApiFetch>(async (input) => {
    if (isViewerRead(input)) return json({ admin: false });
    if (isShareRead(input)) return share();
    const [next, ...rest] = left;
    left = rest;
    return json(next);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data: ThreadPostsData = { pages: [first], pageParams: [{ kind: 'head' }] };
  queryClient.setQueryData(threadPostsKey(THREAD_ID), data);
  queryClient.setQueryData(threadDigestQueryOptions(createApiClient(fetch), THREAD_ID).queryKey, digest);
  render(
    <TestRouter>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={createApiClient(fetch)}>
          <CodeHighlighterProvider highlighter={colouring}>
            <ViewPolicyProvider policy={policy}>
              <Suspense>
                <ThreadView threadID={THREAD_ID} />
              </Suspense>
            </ViewPolicyProvider>
          </CodeHighlighterProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </TestRouter>,
  );
  return {
    fetch,
    queryClient,
    urls: () => fetch.mock.calls.filter(([input]) => !isShareRead(input) && !isViewerRead(input)).map(([input]) => urlText(input)),
    viewerReads: () => fetch.mock.calls.filter(([input]) => isViewerRead(input)).length,
    shareReads: () => fetch.mock.calls.filter(([input]) => isShareRead(input)).length,
  };
};

const setup = (first: ThreadPosts, ...reads: ThreadPosts[]) => renderView(DEFAULT_VIEW_POLICY, first, reads);

/** The share page's policy: still, and without the publish control. */
const sharedPolicy: ViewPolicy = { ...DEFAULT_VIEW_POLICY, live: false, publishControls: false, adminControls: false, backButton: false, digest: false };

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

describe('the digest of the thread', () => {
  const digest: DigestStatus = {
    threadID: THREAD_ID,
    version: 1,
    coversTo: 1 as PostNo,
    behind: 1,
    deletedNos: [],
    deletedOmitted: 0,
    author: { name: 'bot', trip: 'AbCdEfGhIj' as Trip },
    createdAt: 1,
  };
  const withDigest = (policy: ViewPolicy) => renderView(policy, page([post(1), post(2)], ofThread(2)), [], noShareHost, digest);

  it('shows between the header and the posts', () => {
    withDigest(DEFAULT_VIEW_POLICY);
    const row = screen.getByRole('region', { name: '要約' });
    expect([row.previousElementSibling?.tagName, row.nextElementSibling?.tagName]).toEqual(['HEADER', 'OL']);
  });

  it('never shows on the share page, whatever its cache holds', () => {
    withDigest(sharedPolicy);
    expect(screen.queryByRole('region', { name: '要約' })).toBeNull();
  });
});

/** Every socket the page opens, as fakes the test fires. */
const stubSockets = (): (() => readonly FakeSocket[]) => {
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
  return () => sockets;
};

describe('a post deleted while a read that holds it is under way (#281)', () => {
  const visible = post(200, 'the deleted words');
  const removed = { ...deletedPost, no: 200 as PostNo };

  const openWithSlowRead = async (first: ThreadPosts, isSlow: (url: string) => boolean) => {
    const sockets = stubSockets();
    let answer: (response: Response) => void = () => undefined;
    const { fetch, queryClient } = setup(first);
    fetch.mockImplementation(async (input) => {
      const url = urlText(input);
      if (isViewerRead(input)) return json({ admin: false });
      if (isShareRead(input)) return noShareHost();
      if (url.endsWith('/posts/200')) return json(removed);
      return isSlow(url) ? new Promise<Response>((resolve) => (answer = resolve)) : json(page([], first.thread));
    });
    await waitFor(() => expect(sockets()).toHaveLength(1));
    const deletePost = async () => {
      act(() => sockets()[0]?.fire('message', JSON.stringify({ type: 'deleted', no: 200 })));
      await waitFor(() => expect(queryClient.getQueryData(['thread', THREAD_ID, 'post', 200])).toEqual(removed));
    };
    return { sockets, fetch, deletePost, answer: (response: Response) => answer(response) };
  };

  it('shows it as deleted when Latest brings the earlier answer', async () => {
    const { deletePost, answer, fetch } = await openWithSlowRead(page([post(1), post(2)], ofThread(200)), (url) => url.includes('tail=1'));
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));
    await waitFor(() => expect(fetch.mock.calls.some(([input]) => urlText(input).includes('tail=1'))).toBe(true));
    await deletePost();

    await act(async () => answer(json(page([post(199), visible], ofThread(200)))));

    await waitFor(() => expect(ids()).toContain('res-200'));
    expect(screen.queryByText('the deleted words')).toBeNull();
    expect(screen.getByText('This post was deleted.')).toBeTruthy();
  });

  it('shows it as deleted when a pull brings the earlier answer', async () => {
    const { deletePost, answer, sockets, fetch } = await openWithSlowRead(page([post(1), post(2)], ofThread(2)), (url) => url.includes('after=2'));
    act(() => sockets()[0]?.fire('open'));
    await waitFor(() => expect(fetch.mock.calls.some(([input]) => urlText(input).includes('after=2'))).toBe(true));
    await deletePost();

    await act(async () => answer(json(page([visible], ofThread(200)))));

    await waitFor(() => expect(ids()).toContain('res-200'));
    expect(screen.queryByText('the deleted words')).toBeNull();
  });
});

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

  it('shows the rules of the thread under its title', () => {
    const header = () => screen.getByRole('heading', { level: 1 }).parentElement;
    const either = {
      type: 'any',
      rules: [
        { type: 'link', props: { domains: ['music.example'] } },
        { type: 'attachment', props: {} },
      ],
    } as const;
    setup(page([post(1)], { ...thread, postCount: 1, rules: [{ type: 'text', props: { text: '1レスに1曲' } }, either] }));
    expect([...(header()?.querySelectorAll('dl > div') ?? [])].map((row) => row.textContent)).toEqual(['ルール1レスに1曲', 'どれかリンク: music.example添付: 必須']);
    cleanup();

    setup(page([post(1)], { ...thread, postCount: 1 }));
    expect(header()?.querySelector('dl')).toBeNull();
  });

  it('leads from its title to the post it left', () => {
    const source = { threadID: '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as Thread['id'], no: 42 as PostNo, board: 'tech' as Thread['board'], title: '作業環境スレ' };
    setup(page([post(1)], { ...thread, postCount: 1, branchedFrom: source }));

    const link = screen.getByRole('link', { name: '「作業環境スレ」>>42' });
    expect(link.getAttribute('href')).toBe(`/tech/${source.threadID}#res-42`);
    expect(link.closest('p')?.textContent).toBe('「作業環境スレ」>>42から分岐');
    expect(link.closest('header')?.querySelector('h1')).not.toBeNull();
    cleanup();

    setup(page([post(1)], { ...thread, postCount: 1 }));
    expect(screen.queryByText('から分岐')).toBeNull();
  });

  it('shows what the thread is for between its title and its rules, and no box of rules for the kind alone', () => {
    const header = () => screen.getByRole('heading', { level: 1 }).parentElement;
    const shown = () => [...(header()?.querySelectorAll('h1, p, dl') ?? [])].map(({ tagName, textContent }) => [tagName, textContent]);
    const chat = { type: 'kind', props: { kind: 'chat' } };
    setup(page([post(1)], { ...thread, postCount: 1, rules: [{ type: 'length', props: { max: 250 } }, chat] }));
    expect(shown()).toEqual([
      ['H1', thread.title],
      ['P', '雑談短い反応や自分の話を気軽に'],
      ['DL', '文字数250字まで'],
    ]);
    cleanup();

    setup(page([post(1)], { ...thread, postCount: 1, rules: [chat] }));
    expect(shown()).toEqual([
      ['H1', thread.title],
      ['P', '雑談短い反応や自分の話を気軽に'],
    ]);
  });

  it('pulls new posts from the thread end the page opened with, not from the last loaded post', async () => {
    const sockets = stubSockets();
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page([], ofThread(200)));
    await waitFor(() => expect(sockets()).toHaveLength(1));
    act(() => sockets()[0]?.fire('open'));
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
    expect(urls()).toHaveLength(2);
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
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));
    await gapInView();
    await waitFor(() => expect(document.activeElement?.id).toBe('res-200'));
    await gapInView();
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]);
    expect(gapTexts()).toEqual(['148 posts not loaded: 3–150']);
  });

  it('Latest with the newest post loaded scrolls to the end and focuses it', () => {
    setup(page([post(1), post(2)], ofThread(2)));
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));
    expect(scrolledInto).toHaveBeenLastCalledWith('end', { block: 'end', behavior: 'auto' });
    expect(document.activeElement?.id).toBe('res-2');
  });

  it('Latest reads the tail first, then scrolls to the end and focuses the newest post', async () => {
    const { urls } = setup(page([post(1), post(2)], ofThread(200)), page(range(151, 200), ofThread(200)));
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));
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
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));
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

  // The cached posts show first on a return to the thread; the stream's pull brings the rest (#253).
  it.each([
    ['above the end', 5000],
    ['at the end (the thread fits the screen)', 700],
  ])('opens %s at a #res-N link to a post still to arrive: lands on it once the pull brings it', async (_name, bottom) => {
    window.history.replaceState(null, '', '#res-4');
    endBottom = bottom;
    const { queryClient, urls } = setup(page([post(1), post(2)], ofThread(2)));
    await append(queryClient, 3);
    act(() => scrollTo(bottom));
    expect(document.activeElement).toBe(document.body);

    await append(queryClient, 4, 5);

    await waitFor(() => expect(document.activeElement?.id).toBe('res-4'));
    expect(scrolledInto.mock.calls).toEqual([['res-4', { block: 'start', behavior: 'instant' }]]);
    expect(urls()).toEqual([]);
  });

  it.each([
    ['scrolled', () => fireEvent.wheel(window)],
    ['pressed something', () => fireEvent.pointerDown(document.body)],
  ])('gives up a #res-N link to a post still to arrive once the reader %s', async (_name, touch) => {
    window.history.replaceState(null, '', '#res-3');
    const { queryClient } = setup(page([post(1), post(2)], ofThread(2)));
    touch();

    await append(queryClient, 3);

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

  it('keeps a second jump waiting when the read of the first one fails, then lands on the second post', async () => {
    const { fetch } = setup(page([post(1, 'see >>120'), post(2, 'see >>150')], ofThread(200)));
    let failFirst: (error: Error) => void = () => undefined;
    const first = new Promise<Response>((_resolve, reject) => {
      failFirst = reject;
    });
    const jumpVia = async (no: number) => {
      fireEvent.click(screen.getByRole('button', { name: `>>${no}` }));
      const dialog = await screen.findByRole('dialog', { name: `Post ${no}` });
      await within(dialog).findByText('target');
      fireEvent.click(within(dialog).getByRole('link', { name: `Go to post ${no}` }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    fetch
      .mockImplementationOnce(async () => json(post(120, 'target')))
      .mockImplementationOnce(async () => first)
      .mockImplementationOnce(async () => json(post(150, 'target')))
      .mockImplementationOnce(async () => json(page(range(150, 199), ofThread(200))));
    await jumpVia(120);
    await jumpVia(150);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await act(async () => failFirst(new Error('down')));
    await waitFor(() => expect(ids()).toContain('res-150'));
    await waitFor(() => expect(document.activeElement?.id).toBe('res-150'));
    expect(scrolledInto).toHaveBeenLastCalledWith('res-150', { block: 'start', behavior: 'instant' });
  });

  it('先頭へ reads post 1 when it is not loaded, then goes to the top of the page and focuses it', async () => {
    const { urls } = setup(page(range(51, 60), ofThread(60)), page(range(1, 50), ofThread(60)));
    vi.stubGlobal('scrollY', 201);
    act(() => scrollTo(-300));

    fireEvent.click(screen.getByRole('button', { name: '先頭へ' }));

    await waitFor(() => expect(document.activeElement?.id).toBe('res-1'));
    expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000`]);
    expect(windowScrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'instant' });
    expect(scrolledInto).not.toHaveBeenCalled();
  });

  it('先頭へ replaces 最新へ still waiting for the tail: the tail lands without moving the reader', async () => {
    const { fetch } = setup(page(range(1, 3), ofThread(200)));
    let answer: (response: Response) => void = () => undefined;
    fetch.mockImplementationOnce(async () => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal('scrollY', 201);
    act(() => scrollTo(-300));
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));

    fireEvent.click(screen.getByRole('button', { name: '先頭へ' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('res-1'));
    await act(async () => answer(json(page(range(151, 200).toReversed(), ofThread(200)))));

    await waitFor(() => expect(ids()).toContain('res-200'));
    expect(windowScrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'instant' });
    expect(scrolledInto).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe('res-1');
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

describe('ThreadView links', () => {
  const PATH = `/news/${THREAD_ID}`;
  const THREAD_URL = `${window.location.origin}${PATH}`;
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  const share = vi.fn<(data?: ShareData) => Promise<void>>(async () => undefined);

  /** jsdom has neither; a test gives the navigator the ones it needs. Not stubGlobal: react-aria reads navigator. */
  const offer = (found: { readonly share?: typeof share; readonly clipboard?: boolean }) => {
    if (found.share !== undefined) Object.defineProperty(navigator, 'share', { configurable: true, value: found.share });
    if (found.clipboard === true) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  };
  /** The link notice: the status region outside the thread article (the header's status is inside it). */
  const status = (): HTMLElement => {
    const [found, ...rest] = screen.getAllByRole('status').filter((element) => element.closest('article') === null);
    if (found === undefined || rest.length > 0) throw new Error('expected one link notice');
    return found;
  };

  beforeEach(() => {
    window.history.replaceState(null, '', `${PATH}?from=hot#res-2`);
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(navigator, 'clipboard');
    writeText.mockReset();
    writeText.mockImplementation(async () => undefined);
    share.mockReset();
    share.mockImplementation(async () => undefined);
    vi.useRealTimers();
  });

  it('draws 共有 as the share icon alone, named by its word', () => {
    setup(page([post(1)], ofThread(1)));

    const button = screen.getByRole('button', { name: '共有' });

    expect(button.textContent).toBe('');
    expect(button.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
  });

  it('copies the thread URL without the hash or query, says so politely, and clears it after a few seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    offer({ clipboard: true });
    setup(page([post(1)], ofThread(1)));

    fireEvent.click(screen.getByRole('button', { name: '共有' }));

    await waitFor(() => expect(status().textContent).toBe('コピーしました'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(THREAD_URL);
    expect(status().getAttribute('aria-live')).toBe('polite');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(status().textContent).toBe('');
  });

  it('keeps the notice for a few seconds after the latest press, not the first', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    offer({ clipboard: true });
    setup(page([post(1)], ofThread(1)));

    fireEvent.click(screen.getByRole('button', { name: '共有' }));
    await waitFor(() => expect(status().textContent).toBe('コピーしました'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    fireEvent.click(screen.getByRole('button', { name: '共有' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(status().textContent).toBe('コピーしました');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(status().textContent).toBe('');
  });

  it('copies the thread URL on a phone too, never opening its share sheet', async () => {
    window.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)', media: query }) as MediaQueryList;
    offer({ share, clipboard: true });
    setup(page([post(1)], ofThread(1)));

    fireEvent.click(screen.getByRole('button', { name: '共有' }));

    await waitFor(() => expect(status().textContent).toBe('コピーしました'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(THREAD_URL);
    expect(share).not.toHaveBeenCalled();
  });

  it('puts a repeated notice in a new node, so the live region says it again', async () => {
    offer({ clipboard: true });
    setup(page([post(1)], ofThread(1)));

    fireEvent.click(screen.getByRole('button', { name: '共有' }));
    await waitFor(() => expect(status().textContent).toBe('コピーしました'));
    const first = status().firstElementChild;
    fireEvent.click(screen.getByRole('button', { name: '共有' }));
    await waitFor(() => expect(status().firstElementChild).not.toBe(first));

    expect(status().textContent).toBe('コピーしました');
  });

  it('leaves no timer behind when a copy finishes after the view is gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pending: (() => void)[] = [];
    writeText.mockImplementation(async () => new Promise<void>((resolve) => void pending.push(resolve)));
    offer({ clipboard: true });
    setup(page([post(1)], ofThread(1)));

    fireEvent.click(screen.getByRole('button', { name: '共有' }));
    await waitFor(() => expect(pending).toHaveLength(1));
    cleanup();
    vi.clearAllTimers();
    await act(async () => {
      for (const resolve of pending) resolve();
      await Promise.resolve();
    });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('says the copy failed when the clipboard refuses', async () => {
    writeText.mockImplementation(async () => Promise.reject(new Error('denied')));
    offer({ clipboard: true });
    setup(page([post(1)], ofThread(1)));

    fireEvent.click(screen.getByRole('button', { name: '共有' }));

    await waitFor(() => expect(status().textContent).toBe('コピーできませんでした'));
  });

  it('copies a post URL from its menu, even where there is a share sheet', async () => {
    offer({ share, clipboard: true });
    setup(page([post(1), post(2)], ofThread(2)));

    fireEvent.click(screen.getByRole('button', { name: 'レス 2 の操作' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'このレスのリンクをコピー' }));

    await waitFor(() => expect(status().textContent).toBe('コピーしました'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(`${THREAD_URL}#res-2`);
    expect(share).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps the menu button out of the post name', () => {
    setup(page([post(1)], ofThread(1)));
    const article = document.getElementById('res-1');
    const header = document.getElementById(article?.getAttribute('aria-labelledby') ?? '');

    expect(screen.getByRole('button', { name: 'レス 1 の操作' })).toBeTruthy();
    expect(header?.querySelector('button')).toBeNull();
  });
});

describe('ThreadView without live updates (the share page)', () => {
  const still: ViewPolicy = { ...DEFAULT_VIEW_POLICY, live: false };
  let sockets: () => readonly FakeSocket[] = () => [];

  beforeEach(() => {
    sockets = stubSockets();
  });

  it('opens no stream and pulls nothing', async () => {
    const { urls } = renderView(still, page([post(1), post(2)], ofThread(2)), []);
    expect(screen.getByRole('heading', { level: 1, name: '雑談スレ' })).toBeTruthy();
    await act(async () => undefined);
    expect([sockets().length, urls()]).toEqual([0, []]);
  });

  it('shows no new-posts badge, even when a read brings posts past the thread end', async () => {
    const { queryClient } = renderView(still, page([post(1)], ofThread(1)), []);
    await append(queryClient, 2, 3);
    expect(screen.queryByRole('button', { name: /new post/ })).toBeNull();
  });

  it('still reads the tail on Latest', async () => {
    const { urls } = renderView(still, page([post(1), post(2)], ofThread(200)), [page(range(151, 200).toReversed(), ofThread(200))]);
    fireEvent.click(screen.getByRole('button', { name: '最新へ' }));
    await waitFor(() => expect(urls()).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]));
    expect(sockets).toHaveLength(0);
  });
});

describe('ThreadView publish control', () => {
  it('offers to publish on the main host, beside 共有', async () => {
    renderView(DEFAULT_VIEW_POLICY, page([post(1)], ofThread(1)), [], () => json({ share: null }));
    expect(screen.getByRole('heading', { level: 1, name: '雑談スレ' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'スレの操作' }));
    expect(await screen.findByRole('menuitem', { name: '外部に公開' })).toBeTruthy();
  });

  it('shows 公開中 before the title while the thread is public', async () => {
    renderView(DEFAULT_VIEW_POLICY, page([post(1)], ofThread(1)), [], () => json({ share: { url: 'https://share.example/s/t' } }));
    const badge = await screen.findByText('公開中');
    const title = screen.getByRole('heading', { level: 1 });
    expect(badge.compareDocumentPosition(title)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(title.textContent).toBe('雑談スレ');
  });

  it('never reads the share status on the share page', async () => {
    const { shareReads } = renderView(sharedPolicy, page([post(1)], ofThread(1)), [], () => json({ share: null }));
    await act(async () => undefined);
    expect(shareReads()).toBe(0);
    expect(screen.queryByRole('button', { name: 'スレの操作' })).toBeNull();
  });
});
