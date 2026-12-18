// @vitest-environment jsdom
import type { PostNo } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID, visiblePost } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import type { CodeHighlighter } from '../../markdown/highlight/highlighter';
import { CodeHighlighterProvider } from '../../markdown/highlight-context';
import { threadPostsKey } from '../cache';
import { ThreadProvider } from '../thread-context';
import { MAX_PREVIEW_CHARS } from '../../markdown/highlight/budget';
import { ReplyAnchor } from './index';

afterEach(cleanup);

// jsdom has no CSS.escape; react-aria's overlays use it.
globalThis.CSS = { escape: (value: string) => value } as typeof CSS;

const colouring: CodeHighlighter = { highlight: (source) => source.split('\n').map((content) => [{ content, offset: 0, variants: { dark: { color: '#ffffff' } } }]) };

const jumpToPost = vi.fn<(no: number) => void>();

const renderAnchor = (target = visiblePost) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(threadPostsKey(THREAD_ID), { pages: [{ thread: {}, posts: [{ ...target, no: 5 }], nextAfterNo: null }], pageParams: [] });
  return render(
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
    </CodeHighlighterProvider>,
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
});

describe('ReplyAnchor preview', () => {
  // Each press renders the target again, outside the page budget: a preview gets one block's worth.
  it('highlights at most MAX_PREVIEW_CHARS of the previewed post', async () => {
    const block = `\`\`\`ts\n${`${'x'.repeat(99)}\n`.repeat(MAX_PREVIEW_CHARS / 100 - 1)}\`\`\``;
    const markdown = `${block}\n\n${block}`;
    renderAnchor({ ...visiblePost, state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'full', markdown, chars: markdown.length }, attachments: [], replyTo: [] } });
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const dialog = await screen.findByRole('dialog');
    expect([...dialog.querySelectorAll('pre code')].map((code) => code.querySelector('span') !== null)).toEqual([true, false]);
  });
});
