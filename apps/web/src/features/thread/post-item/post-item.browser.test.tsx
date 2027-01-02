import type { Post, Trip } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { THREAD_ID, visiblePost } from '../../../server/domain.fixture';
import '../../../styles.css';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import type { ReplyAnchorComponent } from '../../markdown/post-markdown';
import { LinkNoticeProvider } from '../link-notice';
import { TestRouter } from '../router.fixture';
import { PostItem, type PostItemProps } from './index';

const PHONE = { width: 375, height: 667 } as const;

const Anchor: ReplyAnchorComponent = ({ children }) => <span>{children}</span>;

const byName = (name: string): Post =>
  visiblePost.state.kind === 'visible' ? { ...visiblePost, state: { ...visiblePost.state, author: { name, trip: 'AbCdEfGhIj' as Trip }, attachments: [] } } : visiblePost;

const show = async (name: string, variant: PostItemProps['variant']) => {
  await page.viewport(PHONE.width, PHONE.height);
  await render(
    // The page's gutter: a post in the thread reaches into it with a negative margin.
    // oxlint-disable-next-line react/forbid-dom-props -- a test's page frame
    <div style={{ paddingInline: 12 }}>
      <TestRouter>
        <QueryClientProvider client={new QueryClient()}>
          <ApiClientProvider client={createApiClient(async () => Response.json({}))}>
            <LinkNoticeProvider>
              <PostItem threadID={THREAD_ID} post={byName(name)} anchor={Anchor} variant={variant} highlightChars={0} />
            </LinkNoticeProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </TestRouter>
    </div>,
  );
  return page.getByText(name).element();
};

afterEach(async () => {
  await page.viewport(1280, 800);
});

describe('PostItem on a phone', () => {
  it.each(['list', 'preview'] as const)('breaks a name without spaces, so the page does not scroll sideways (%s)', async (variant) => {
    const name = await show('W'.repeat(64), variant);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE.width);
    expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(PHONE.width);
    const trip = page.getByText('◆AbCdEfGhIj').element();
    // The words, not the element: the row stretches it to the height of the name.
    const words = document.createRange();
    words.selectNodeContents(trip);
    expect(words.getBoundingClientRect().height).toBeLessThan(24);
    expect(trip.getBoundingClientRect().right).toBeLessThanOrEqual(PHONE.width);
  });
});
