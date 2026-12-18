// @vitest-environment jsdom
import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import type { PostNo } from '@bot-2ch/domain/model';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID } from '../../../server/domain.fixture';
import type { PostChunk } from '../../../server/services/types';
import { type FetchChunk, PostBody } from './index';

afterEach(cleanup);

const Anchor = ({ children }: { readonly no: PostNo; readonly children: ReactNode }) => <span>{children}</span>;
const chunk = (offset: number, text: string, nextOffset: number | null): PostChunk => ({ threadID: THREAD_ID, no: 1 as PostNo, text, offset, totalChars: 99, nextOffset });
const more = () => screen.getByRole('button', { name: '続きを読む' });

describe('PostBody', () => {
  it('shows a short body without a control', () => {
    render(<PostBody body={{ kind: 'full', markdown: 'short', chars: 5 }} attachments={[]} anchor={Anchor} fetchChunk={vi.fn<FetchChunk>()} />);
    expect(screen.getByText('short')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reveals a long full body locally', () => {
    const fetchChunk = vi.fn<FetchChunk>();
    const markdown = `${'a'.repeat(MAX_RENDER_CHARS)}TAIL`;
    const { container } = render(<PostBody body={{ kind: 'full', markdown, chars: markdown.length }} attachments={[]} anchor={Anchor} fetchChunk={fetchChunk} />);
    expect(container.textContent).not.toContain('TAIL');
    fireEvent.click(more());
    expect(container.textContent).toContain('TAIL');
    expect(fetchChunk).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.activeElement).toBe(container.firstElementChild);
  });

  it('keeps focus on the button while more is left, and moves it to the body once the last chunk is in', async () => {
    const fetchChunk = vi.fn<FetchChunk>(async (offset) => (offset === 0 ? chunk(0, 'one ', 4) : chunk(4, 'two', null)));
    const { container } = render(<PostBody body={{ kind: 'truncated', excerpt: 'ex', chars: 7 }} attachments={[]} anchor={Anchor} fetchChunk={fetchChunk} />);
    more().focus();
    fireEvent.click(more());
    await waitFor(() => expect(container.textContent).toContain('one'));
    expect(document.activeElement).not.toBe(container.firstElementChild);
    more().focus();
    fireEvent.click(more());
    await waitFor(() => expect(container.textContent).toContain('two'));

    expect(document.activeElement).toBe(container.firstElementChild);
    expect(container.firstElementChild?.getAttribute('tabindex')).toBe('-1');
  });

  it('does not take focus for a body that was short from the start', () => {
    const { container } = render(<PostBody body={{ kind: 'full', markdown: 'short', chars: 5 }} attachments={[]} anchor={Anchor} fetchChunk={vi.fn<FetchChunk>()} />);
    expect(document.activeElement).not.toBe(container.firstElementChild);
  });

  it('pulls a truncated body chunk by chunk and renders the concatenation', async () => {
    const fetchChunk = vi.fn<FetchChunk>(async (offset) => (offset === 0 ? chunk(0, '**bo', 4) : chunk(4, 'ld**', null)));
    const { container } = render(<PostBody body={{ kind: 'truncated', excerpt: 'excerpt', chars: 8 }} attachments={[]} anchor={Anchor} fetchChunk={fetchChunk} />);
    expect(container.textContent).toContain('excerpt');
    fireEvent.click(more());
    await waitFor(() => expect(container.textContent).toContain('**bo'));
    fireEvent.click(more());
    await waitFor(() => expect(container.querySelector('strong')?.textContent).toBe('bold'));
    expect(fetchChunk.mock.calls).toEqual([
      [0, MAX_RENDER_CHARS],
      [4, MAX_RENDER_CHARS],
    ]);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers a retry after a failed pull', async () => {
    const fetchChunk = vi
      .fn<FetchChunk>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(chunk(0, 'whole', null));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(<PostBody body={{ kind: 'truncated', excerpt: 'ex', chars: 5 }} attachments={[]} anchor={Anchor} fetchChunk={fetchChunk} />);
    fireEvent.click(more());
    const retry = await screen.findByRole('button', { name: '読み込めませんでした。もう一度読む' });
    fireEvent.click(retry);
    await waitFor(() => expect(container.textContent).toContain('whole'));
  });
});
