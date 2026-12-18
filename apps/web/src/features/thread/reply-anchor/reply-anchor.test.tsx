// @vitest-environment jsdom
import type { PostNo } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID, visiblePost } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { threadPostsKey } from '../cache';
import { ThreadProvider } from '../thread-context';
import { moveToPost, ReplyAnchor } from './index';

afterEach(cleanup);

// jsdom has no CSS.escape; react-aria's overlays use it.
globalThis.CSS = { escape: (value: string) => value } as typeof CSS;

const renderAnchor = () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(threadPostsKey(THREAD_ID), { pages: [{ thread: {}, posts: [{ ...visiblePost, no: 5 }], nextAfterNo: null }], pageParams: [] });
  return render(
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={createApiClient(async () => Response.json({}))}>
        <ThreadProvider threadID={THREAD_ID}>
          <article id="res-5" tabIndex={-1}>
            target
          </article>
          <ReplyAnchor no={5 as PostNo}>&gt;&gt;5</ReplyAnchor>
        </ThreadProvider>
      </ApiClientProvider>
    </QueryClientProvider>,
  );
};

describe('ReplyAnchor', () => {
  it('names the button by its visible >>N', () => {
    renderAnchor();
    expect(screen.getByRole('button', { name: '>>5' })).toBeDefined();
  });

  it('closes the popover and moves focus to the post when "レス N へ移動" is pressed', async () => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn<Element['scrollIntoView']>();
    renderAnchor();
    fireEvent.click(screen.getByRole('button', { name: '>>5' }));
    const jump = await vi.waitFor(() => screen.getByText('レス 5 へ移動'));

    fireEvent.click(jump);
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement?.id).toBe('res-5');
    expect(window.location.hash).toBe('#res-5');
    vi.useRealTimers();
  });
});

describe('moveToPost', () => {
  it('still sets the hash when the post is not on the page', () => {
    moveToPost(999);
    expect(window.location.hash).toBe('#res-999');
  });
});
