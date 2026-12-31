// @vitest-environment jsdom
import type { PostNo } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider } from 'react-aria-components';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID, visiblePost } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import type { CodeHighlighter } from '../../markdown/highlight/highlighter';
import { CodeHighlighterProvider } from '../../markdown/highlight-context';
import { threadPostsKey } from '../cache';
import { ThreadProvider } from '../thread-context';
import { MAX_PREVIEW_CHARS } from '../../markdown/highlight/budget';
import { routerHref, routerNavigate } from '../../route/router-href';
import { TestRouter } from '../router.fixture';
import { ReplyAnchor } from './index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom has no CSS.escape; react-aria's overlays use it.
globalThis.CSS = { escape: (value: string) => value } as typeof CSS;

const colouring: CodeHighlighter = { highlight: (source) => source.split('\n').map((content) => [{ content, offset: 0, variants: { dark: { color: '#ffffff' } } }]) };

const jumpToPost = vi.fn<(no: number) => void>();
const routeTo = vi.fn<(to: string) => Promise<void>>(async () => undefined);
/** The app's RouterProvider (routes/__root.tsx): the router builds and navigates to every href but an in-page fragment. */
const useHref = (href: string): string => routerHref(href, (to) => `/news/abc/${to}`);
const navigate = async (href: string): Promise<void> => routerNavigate(href, routeTo);

const renderAnchor = (target = visiblePost) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(threadPostsKey(THREAD_ID), { pages: [{ thread: {}, posts: [{ ...target, no: 5 }], nextAfterNo: null }], pageParams: [] });
  return render(
    <TestRouter>
      <RouterProvider navigate={navigate} useHref={useHref}>
        <CodeHighlighterProvider highlighter={colouring}>
          <QueryClientProvider client={queryClient}>
            <ApiClientProvider client={createApiClient(async () => Response.json({}))}>
              <ThreadProvider threadID={THREAD_ID} jumpToPost={jumpToPost}>
                <article id="res-5" tabIndex={-1}>
                  target
                </article>
                <ReplyAnchor no={5 as PostNo}>&gt;&gt;5</ReplyAnchor>
              </ThreadProvider>
            </ApiClientProvider>
          </QueryClientProvider>
        </CodeHighlighterProvider>
      </RouterProvider>
    </TestRouter>,
  );
};

describe('ReplyAnchor', () => {
  it('names the button by its visible >>N', () => {
    renderAnchor();
    expect(screen.getByRole('button', { name: '>>5' })).toBeDefined();
  });

  it('closes the popover, keeps the hash and asks the thread view to move to the post when "Go to post N" is pressed', async () => {
    vi.useFakeTimers();
    jumpToPost.mockClear();
    renderAnchor();
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const jump = await vi.waitFor(() => screen.getByText('Go to post 5'));

    fireEvent.click(jump);
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(jumpToPost).toHaveBeenCalledExactlyOnceWith(5);
    expect(window.location.hash).toBe('#res-5');
    vi.useRealTimers();
  });

  it('links "Go to post N" to the in-page fragment and keeps the router out of the press', async () => {
    vi.useFakeTimers();
    jumpToPost.mockClear();
    routeTo.mockClear();
    window.history.replaceState(null, '', '/');
    const entries = window.history.length;
    renderAnchor();
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const jump = await vi.waitFor(() => screen.getByRole('link', { name: 'Go to post 5' }));
    expect(jump.getAttribute('href')).toBe('#res-5');
    expect(jump.hasAttribute('data-rac')).toBe(true);

    fireEvent.click(jump);
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(routeTo).not.toHaveBeenCalled();
    expect(jumpToPost).toHaveBeenCalledExactlyOnceWith(5);
    // One entry of the router's own: its index counts what 戻る can go back to.
    expect(window.history.length).toBe(entries + 1);
    expect(window.history.state).toMatchObject({ __TSR_index: 1 });
    expect(window.location.hash).toBe('#res-5');
    vi.useRealTimers();
  });

  // The browser opens a modifier click in a new tab or window, so the current page stays where it is.
  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }])('leaves the current page alone on a modifier click of "Go to post N" (%o)', async (modifier) => {
    vi.useFakeTimers();
    jumpToPost.mockClear();
    renderAnchor();
    const entries = window.history.length;
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const jump = await vi.waitFor(() => screen.getByRole('link', { name: 'Go to post 5' }));

    fireEvent.click(jump, modifier);
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(jumpToPost).not.toHaveBeenCalled();
    expect(window.history.length).toBe(entries);
    vi.useRealTimers();
  });
});

describe('ReplyAnchor after a failed read (#266)', () => {
  const failingOnce = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const renderFailing = (answers: readonly Response[], client = failingOnce()) => {
    let left = answers;
    const fetch = vi.fn<ApiFetch>(async () => {
      const [next = Response.json({ ...visiblePost, no: 5 }), ...rest] = left;
      left = rest;
      return next;
    });
    render(
      <TestRouter>
        <CodeHighlighterProvider highlighter={colouring}>
          <QueryClientProvider client={client}>
            <ApiClientProvider client={createApiClient(fetch)}>
              <ThreadProvider threadID={THREAD_ID} jumpToPost={jumpToPost}>
                <ReplyAnchor no={5 as PostNo}>&gt;&gt;5</ReplyAnchor>
              </ThreadProvider>
            </ApiClientProvider>
          </QueryClientProvider>
        </CodeHighlighterProvider>
      </TestRouter>,
    );
    return fetch;
  };
  const open = async () => {
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    return screen.findByRole('dialog');
  };
  const close = async () => {
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };

  it('reads the post again when the preview is opened again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetch = renderFailing([new Response(null, { status: 500 })]);
    expect(await within(await open()).findByText('Could not load this post.')).toBeTruthy();
    await close();

    const dialog = await open();

    await waitFor(() => expect(within(dialog).getByRole('article')).toBeTruthy());
    expect(within(dialog).queryByText('Could not load this post.')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps showing a post it has when only the read after it failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = failingOnce();
    const fetch = renderFailing([Response.json({ ...visiblePost, no: 5 }), new Response(null, { status: 500 })], client);
    const first = await open();
    await waitFor(() => expect(within(first).getByRole('article')).toBeTruthy());
    await close();
    await act(async () => client.refetchQueries());
    expect(fetch).toHaveBeenCalledTimes(2);

    const dialog = await open();

    expect(within(dialog).getByRole('article')).toBeTruthy();
    expect(within(dialog).queryByText('Could not load this post.')).toBeNull();
  });

  it('asks nothing while a refused read still has to wait', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetch = renderFailing([new Response(null, { status: 429, headers: { 'Retry-After': '30' } })]);
    await within(await open()).findByText('Could not load this post.');
    await close();

    await within(await open()).findByText('Could not load this post.');

    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('ReplyAnchor preview', () => {
  // The preview is already a popover; the post's link is in its menu in the list.
  it('has no post menu in the preview', async () => {
    renderAnchor();
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Go to post 5')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /の操作$/ })).toBeNull();
  });

  // Each press renders the target again, outside the page budget: a preview gets one block's worth.
  it('highlights at most MAX_PREVIEW_CHARS of the previewed post', async () => {
    const block = `\`\`\`ts\n${`${'x'.repeat(99)}\n`.repeat(MAX_PREVIEW_CHARS / 100 - 1)}\`\`\``;
    const markdown = `${block}\n\n${block}`;
    renderAnchor({
      ...visiblePost,
      state: {
        kind: 'visible',
        author: { name: '名無し', trip: null },
        body: { kind: 'full', markdown, chars: markdown.length, textChars: markdown.length },
        attachments: [],
        replyTo: [],
        correctedBy: [],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const dialog = await screen.findByRole('dialog');
    expect([...dialog.querySelectorAll('pre code')].map((code) => code.querySelector('span') !== null)).toEqual([true, false]);
  });
});
