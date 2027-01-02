import type { PostNo } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { SLUG, THREAD_ID } from '../../../server/domain.fixture';
import '../../../styles.css';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { TestRouter } from '../../thread/router.fixture';
import { SearchResults } from './index';

const PHONE = { width: 375, height: 667 } as const;

const showHit = async (title: string) => {
  await page.viewport(PHONE.width, PHONE.height);
  const hit = { board: SLUG, threadID: THREAD_ID, title, no: 1 as PostNo, excerpt: '本文' };
  const client = createApiClient(async () => new Response(JSON.stringify({ hits: [hit], nextCursor: null }), { headers: { 'content-type': 'application/json' } }));
  await render(
    <TestRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ApiClientProvider client={client}>
          <Suspense>
            <SearchResults query="abc" />
          </Suspense>
        </ApiClientProvider>
      </QueryClientProvider>
    </TestRouter>,
  );
  await expect.element(page.getByRole('link')).toBeVisible();
};

afterEach(async () => {
  await page.viewport(1280, 800);
});

describe('SearchResults on a phone', () => {
  it('breaks a title without spaces, so the page does not scroll sideways', async () => {
    await showHit('a'.repeat(200));
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE.width);
    expect(page.getByRole('link').element().getBoundingClientRect().right).toBeLessThanOrEqual(PHONE.width);
  });
});
