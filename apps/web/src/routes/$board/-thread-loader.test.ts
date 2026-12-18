import type { PostNo } from '@bot-2ch/domain/model';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { THREAD_ID, thread, visiblePost } from '../../server/domain.fixture';
import { type ApiFetch, createApiClient } from '../../features/api/client';
import { threadPostsKey } from '../../features/thread/cache';
import { Route } from './$threadId';

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

describe('/$board/$threadId loader (SSR)', () => {
  it('reads the newest posts first and warms the cache the view reads', async () => {
    const page = { thread, posts: [3, 2, 1].map((no) => ({ ...visiblePost, no: no as PostNo })), nextAfterNo: 3, nextBeforeNo: 1 };
    const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify(page), { headers: { 'content-type': 'application/json' } }));
    const queryClient = new QueryClient();
    const loader = Route.options.loader as unknown as (match: { context: unknown; params: unknown }) => Promise<{ title: string | undefined }>;

    expect(await loader({ context: { queryClient, api: createApiClient(fetch) }, params: { board: 'news', threadId: THREAD_ID } })).toEqual({ title: thread.title });
    expect(fetch.mock.calls.map(([input]) => urlText(input))).toEqual([`/api/threads/${THREAD_ID}/posts?limit=50&max_chars=20000&tail=1&order=desc`]);
    expect(queryClient.getQueryData(threadPostsKey(THREAD_ID))).toEqual({ pages: [page], pageParams: [{ kind: 'tail' }] });
  });
});
