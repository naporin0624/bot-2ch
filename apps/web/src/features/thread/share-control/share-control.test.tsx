// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THREAD_ID } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import { threadShareQueryOptions } from '../../api/queries';
import { sharesKey } from '../../share/cache';
import { LinkNoticeProvider } from '../link-notice';
import { ThreadMenu } from '../thread-menu';
import { PublicActions, PublishBadge, PublishFailure, usePublishedControl, useShareControl } from './index';

const URL_ = 'https://share.example/s/token';
const SHARE_PATH = `/api/threads/${THREAD_ID}/share`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));
const bodyOf = (init: RequestInit | undefined): unknown => (typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);

type Answers = { readonly get: () => Response; readonly post?: () => Response; readonly del?: (body: unknown) => Response };

const fakeAPI = ({ get, post = () => json({ share: { url: URL_ } }), del = () => json({ share: null }) }: Answers) =>
  vi.fn<ApiFetch>(async (input, init) => {
    if (urlText(input) !== SHARE_PATH) return json({ error: 'NOT_FOUND' }, 404);
    switch (init?.method) {
      case 'POST':
        return post();
      case 'DELETE':
        return del(bodyOf(init));
      default:
        return get();
    }
  });

const nothing = (): void => undefined;

const Harness = () => {
  const control = useShareControl(THREAD_ID);
  return (
    <header>
      <PublishBadge state={control.state} isCompact={false} />
      <ThreadMenu control={control} onGone={nothing} />
      <PublishFailure state={control.state} />
      <h1>雑談スレ</h1>
    </header>
  );
};

const revoked = async (): Promise<void> => undefined;
const stillLive = async () => ({ url: URL_ });

/** A row of the published list. */
const ListedHarness = () => {
  const { state, dispatch } = usePublishedControl({ threadID: THREAD_ID, url: URL_, onRevoked: revoked, onCheck: stillLive });
  return <PublicActions state={state} dispatch={dispatch} />;
};

const newQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const appOf = (fetch: ApiFetch, queryClient: QueryClient, control = <Harness />) => (
  <QueryClientProvider client={queryClient}>
    <ApiClientProvider client={createApiClient(fetch)}>
      <LinkNoticeProvider>{control}</LinkNoticeProvider>
    </ApiClientProvider>
  </QueryClientProvider>
);

const setup = (fetch: ApiFetch, { strict = false, queryClient = newQueryClient() }: { readonly strict?: boolean; readonly queryClient?: QueryClient } = {}) => {
  const app = appOf(fetch, queryClient);
  render(strict ? <StrictMode>{app}</StrictMode> : app);
};

const methods = (fetch: ReturnType<typeof fakeAPI>) => fetch.mock.calls.map(([, init]) => init?.method ?? 'GET');

const openMenu = async (): Promise<readonly HTMLElement[]> => {
  fireEvent.click(await screen.findByRole('button', { name: 'スレの操作' }));
  return screen.findAllByRole('menuitem');
};

const choose = async (name: string): Promise<void> => {
  await openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

/** What the menu offers now; it is closed again. */
const offered = async (): Promise<readonly (string | null)[]> => {
  const names = (await openMenu()).map((item) => item.textContent);
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  return names;
};

const PRIVATE = ['外部に公開'];
const PUBLIC = ['公開URLをコピー', '公開をやめる'];

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  // jsdom has no CSS.escape; react-aria's overlays use it.
  globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  cleanup();
});

describe('ShareControl', () => {
  it('publishes a private thread, shows it as public at once and copies its URL', async () => {
    const fetch = fakeAPI({ get: () => json({ share: null }) });
    setup(fetch);

    await choose('外部に公開');

    expect(await screen.findByText('公開中')).toBeTruthy();
    expect(await screen.findByText('コピーしました')).toBeTruthy();
    expect(await offered()).toEqual(PUBLIC);
    expect(methods(fetch)).toEqual(['GET', 'POST']);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(URL_);
  });

  it('stays public when only the copy fails, says so, and 公開URLをコピー still works', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeText.mockRejectedValueOnce(new Error('denied'));
    setup(fakeAPI({ get: () => json({ share: null }) }));

    await choose('外部に公開');

    expect(await screen.findByText('コピーできませんでした')).toBeTruthy();
    expect(screen.getByText('公開中')).toBeTruthy();
    await choose('公開URLをコピー');
    expect(await screen.findByText('コピーしました')).toBeTruthy();
  });

  it('says nothing about a copy when the publish fails', async () => {
    setup(fakeAPI({ get: () => json({ share: null }), post: () => json({ error: 'INTERNAL' }, 500) }));

    await choose('外部に公開');

    await waitFor(() => expect(screen.getByRole('alert').textContent).not.toBe(''));
    expect(screen.queryByText(/コピー(しました|できませんでした)/)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('draws each action of the menu as an icon with its words', async () => {
    setup(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));

    const items = await openMenu();

    expect(items.map((item) => [item.textContent, item.querySelectorAll('svg[aria-hidden="true"]').length])).toEqual(PUBLIC.map((name) => [name, 1]));
  });

  it('marks a public thread with a globe beside 公開中', async () => {
    setup(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));

    const badge = await screen.findByText('公開中');

    expect(badge.textContent).toBe('公開中');
    expect(badge.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
  });

  it('reads the status once under StrictMode', async () => {
    const fetch = fakeAPI({ get: () => json({ share: null }) });
    setup(fetch, { strict: true });

    expect(await offered()).toEqual(PRIVATE);
    expect(methods(fetch)).toEqual(['GET']);
  });

  it('copies the public URL and says so', async () => {
    setup(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));

    await choose('公開URLをコピー');

    expect(await screen.findByText('コピーしました')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(URL_);
  });

  it('revokes the link it shows after the confirm dialog and goes back to private', async () => {
    let live: string | null = URL_;
    const revoked = vi.fn<(body: unknown) => void>();
    const fetch = fakeAPI({
      get: () => json({ share: live === null ? null : { url: live } }),
      del: (body) => {
        revoked(body);
        live = null;
        return json({ revoked: { threadID: THREAD_ID } });
      },
    });
    setup(fetch);

    await choose('公開をやめる');
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('この URL は二度と開けなくなります');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    await waitFor(() => expect(screen.queryByText('公開中')).toBeNull());
    expect(await offered()).toEqual(PRIVATE);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(methods(fetch)).toEqual(['GET', 'DELETE', 'GET']));
    expect(revoked).toHaveBeenCalledExactlyOnceWith({ url: URL_ });
  });

  it('names the link it shows, not the newer one, and then shows the newer one (issue #87)', async () => {
    const newer = 'https://share.example/s/newer';
    let live = URL_;
    const revoked = vi.fn<(body: unknown) => void>();
    setup(
      fakeAPI({
        get: () => json({ share: { url: live } }),
        del: (body) => {
          revoked(body);
          return json({ revoked: { threadID: THREAD_ID } });
        },
      }),
    );
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');

    live = newer;
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await choose('公開URLをコピー');
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(newer));
    expect(screen.getByText('公開中')).toBeTruthy();
    expect(revoked).toHaveBeenCalledExactlyOnceWith({ url: URL_ });
  });

  it('keeps the share when the dialog is cancelled', async () => {
    const fetch = fakeAPI({ get: () => json({ share: { url: URL_ } }) });
    setup(fetch);

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByText('公開中')).toBeTruthy();
    expect(methods(fetch)).toEqual(['GET']);
  });

  const refusals = [
    ['a banned viewer', 'PRINCIPAL_BANNED', 403, '書き込みを止められているため、'],
    ['too many writes', 'RATE_LIMITED', 429, '1 分ほど待ってから'],
  ] as const;

  it.each(refusals)('does not ask %s to press 外部に公開 again at once (issue #105)', async (_name, error, status, words) => {
    setup(fakeAPI({ get: () => json({ share: null }), post: () => json({ error }, status) }));

    await choose('外部に公開');

    const alert = (await screen.findByRole('alert')).textContent;
    expect(alert).toContain(words);
    expect(alert).not.toContain('もう一度');
  });

  it.each(refusals)('does not ask %s to press 公開をやめる again at once (issue #105)', async (_name, error, status, words) => {
    setup(fakeAPI({ get: () => json({ share: { url: URL_ } }), del: () => json({ error }, status) }));

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    const alert = (await screen.findByRole('alert')).textContent;
    expect(alert).toContain(words);
    expect(alert).not.toContain('もう一度');
  });

  it('says a failed publish inline and publishes on the next press', async () => {
    let fail = true;
    const fetch = fakeAPI({ get: () => json({ share: null }), post: () => (fail ? json({ error: 'STORAGE_UNAVAILABLE' }, 503) : json({ share: { url: URL_ } })) });
    setup(fetch);

    await choose('外部に公開');
    expect((await screen.findByRole('alert')).textContent).toBe('公開できませんでした。もう一度押してください');

    fail = false;
    await choose('外部に公開');
    expect(await screen.findByText('公開中')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the dialog open with an alert when the revoke fails', async () => {
    setup(fakeAPI({ get: () => json({ share: { url: URL_ } }), del: () => json({ error: 'STORAGE_UNAVAILABLE' }, 503) }));

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    expect((await screen.findByRole('alert')).textContent).toBe('公開をやめられませんでした。もう一度押してください');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it.each([
    ['no share host (503)', json({ error: 'SHARE_UNAVAILABLE' }, 503)],
    ['a deleted thread (404)', json({ error: 'THREAD_NOT_FOUND' }, 404)],
  ])('renders nothing for %s', async (_name, response) => {
    const fetch = fakeAPI({ get: () => response });
    setup(fetch);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => Promise.resolve());

    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByText('公開中')).toBeNull();
  });

  it('hides on a transient status failure and reads it again when the window regains focus', async () => {
    let fail = true;
    const fetch = fakeAPI({ get: () => (fail ? json({ error: 'INTERNAL' }, 500) : json({ share: null })) });
    setup(fetch);
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await act(async () => Promise.resolve());
    expect(screen.queryAllByRole('button')).toEqual([]);

    fail = false;
    fireEvent.focus(window);

    await waitFor(() => expect(screen.queryByText('公開中')).toBeNull());
    expect(await offered()).toEqual(PRIVATE);
    expect(methods(fetch)).toEqual(['GET', 'GET']);
  });

  it('does not read the status again on focus when there is no share host', async () => {
    const fetch = fakeAPI({ get: () => json({ error: 'SHARE_UNAVAILABLE' }, 503) });
    setup(fetch);
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await act(async () => Promise.resolve());

    fireEvent.focus(window);
    await act(async () => Promise.resolve());

    expect(fetch).toHaveBeenCalledOnce();
  });

  it('hides when the share became unavailable on publish', async () => {
    setup(fakeAPI({ get: () => json({ share: null }), post: () => json({ error: 'SHARE_UNAVAILABLE' }, 503) }));

    await choose('外部に公開');

    await waitFor(() => expect(screen.queryAllByRole('button')).toEqual([]));
  });
});

describe('ShareControl after the route loader read the status', () => {
  /** The cache as the loader leaves it, with that read already counted out of `fetch`. */
  const loaded = async (fetch: ReturnType<typeof fakeAPI>) => {
    const queryClient = newQueryClient();
    await queryClient.prefetchQuery(threadShareQueryOptions(createApiClient(fetch), THREAD_ID));
    fetch.mockClear();
    return queryClient;
  };

  const statusOf = (queryClient: QueryClient) => queryClient.getQueryData(['thread', THREAD_ID, 'share']);

  it.each([
    ['private', null, PRIVATE],
    ['public', { url: URL_ }, PUBLIC],
  ])('draws the menu button of a %s thread in the server HTML, hydrates it as it is and reads the status once more', async (_name, share, names) => {
    const fetch = fakeAPI({ get: () => json({ share }) });
    const queryClient = await loaded(fetch);
    const consoleError = vi.spyOn(console, 'error');
    const container = document.createElement('div');
    document.body.appendChild(container);
    container.innerHTML = renderToString(appOf(fetch, queryClient));
    const served = [...container.querySelectorAll('button')];
    expect(served.map((button) => button.getAttribute('aria-label'))).toEqual(['スレの操作']);
    expect(container.textContent?.includes('公開中')).toBe(share !== null);

    render(appOf(fetch, queryClient), { container, hydrate: true });
    await act(async () => Promise.resolve());

    expect([...container.querySelectorAll('button')]).toEqual(served);
    expect(consoleError).not.toHaveBeenCalled();
    expect(await offered()).toEqual(names);
    expect(methods(fetch)).toEqual(['GET']);
    consoleError.mockRestore();
  });

  it('reads the status itself when the last read failed, even with an older answer in the cache', async () => {
    let fail = false;
    const fetch = fakeAPI({ get: () => (fail ? json({ error: 'INTERNAL' }, 500) : json({ share: { url: URL_ } })) });
    const queryClient = await loaded(fetch);
    fail = true;
    await queryClient.prefetchQuery(threadShareQueryOptions(createApiClient(fetch), THREAD_ID));
    fetch.mockClear();

    expect(renderToString(appOf(fetch, queryClient))).not.toContain('公開中');
    setup(fetch, { queryClient });

    await waitFor(() => expect(methods(fetch)).toEqual(['GET']));
  });

  it('keeps what a publish and a revoke answered, so the next visit does not start from the old status', async () => {
    const fetch = fakeAPI({ get: () => json({ share: null }) });
    const queryClient = await loaded(fetch);
    setup(fetch, { queryClient });

    await choose('外部に公開');
    await choose('公開をやめる');
    expect(statusOf(queryClient)).toEqual({ url: URL_ });
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    await waitFor(() => expect(screen.queryByText('公開中')).toBeNull());
    // Null once the read after the revoke has answered.
    await waitFor(() => expect(statusOf(queryClient)).toBeNull());
  });

  it('forgets the status on a revoke in the published list: the thread may be private, or have a newer link, so it is read again', async () => {
    const fetch = fakeAPI({ get: () => json({ share: { url: URL_ } }) });
    const queryClient = await loaded(fetch);
    render(appOf(fetch, queryClient, <ListedHarness />));

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    await waitFor(() => expect(methods(fetch)).toEqual(['DELETE']));
    await waitFor(() => expect(statusOf(queryClient)).toBeUndefined());
  });

  /** A GET that answers when the test says so. */
  const heldAPI = () => {
    let answerNow: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      answerNow = resolve;
    });
    const fetch = vi.fn<ApiFetch>(async (_input, init) => (init?.method === 'POST' ? json({ share: { url: URL_ } }) : held));
    return { fetch, answer: async (response: Response) => act(async () => answerNow(response)) };
  };

  it.each([
    ['published', null, { url: URL_ }, PUBLIC],
    ['revoked', { url: URL_ }, null, PRIVATE],
  ])('corrects a cached status when the thread was %s elsewhere since, without taking the focus', async (_name, before, now, names) => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: before }) }));
    setup(fakeAPI({ get: () => json({ share: now }) }), { queryClient });

    await waitFor(() => expect(screen.queryByText('公開中') !== null).toBe(now !== null));
    expect(document.activeElement).toBe(document.body);
    expect(await offered()).toEqual(names);
  });

  it('shows the cached status as it is, ready to press, while it is read again', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const { fetch, answer } = heldAPI();
    setup(fetch, { queryClient });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());

    const button = screen.getByRole('button', { name: 'スレの操作' });
    expect(button.getAttribute('data-pending')).toBeNull();
    expect(button.getAttribute('aria-disabled')).toBeNull();
    await answer(json({ share: null }));

    expect(screen.getByRole('button', { name: 'スレの操作' })).toBe(button);
    expect(await offered()).toEqual(PRIVATE);
  });

  it('keeps the cached status when reading it again fails, and tries once more on focus', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    let fail = true;
    const fetch = fakeAPI({ get: () => (fail ? json({ error: 'INTERNAL' }, 500) : json({ share: null })) });
    setup(fetch, { queryClient });
    await waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(screen.getByText('公開中')).toBeTruthy();

    fail = false;
    fireEvent.focus(window);

    await waitFor(() => expect(screen.queryByText('公開中')).toBeNull());
    expect(await offered()).toEqual(PRIVATE);
    expect(methods(fetch)).toEqual(['GET', 'GET']);
    warn.mockRestore();
  });

  it('drops its own read of the status that was still out when the publish answered: that answer is older', async () => {
    const warn = vi.spyOn(console, 'warn');
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const { fetch, answer } = heldAPI();
    setup(fetch, { queryClient });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());

    await choose('外部に公開');
    await screen.findByText('公開中');
    await answer(json({ share: null }));

    expect(screen.getByText('公開中')).toBeTruthy();
    expect(statusOf(queryClient)).toEqual({ url: URL_ });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  /** What the menu offers once the page says that the thread is public, or no longer does. */
  const offeredOnce = async (isPublic: boolean): Promise<readonly (string | null)[]> => {
    await waitFor(() => expect(screen.queryByText('公開中') !== null).toBe(isPublic));
    return offered();
  };

  it.each<[string, (answer: (response: Response) => Promise<void>) => Promise<void>]>([
    ['answers while the dialog is open', async (answer) => answer(json({ share: null }))],
    ['is still out', async () => undefined],
  ])('reads an old link again when its dialog is cancelled and the first check %s', async (_name, meanwhile) => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, answer } = heldAPI();
    setup(fetch, { queryClient });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    await meanwhile(answer);
    fetch.mockImplementation(async () => json({ share: null }));
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    await answer(json({ share: null }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
  });

  it('reads an old link again when its dialog is cancelled after the first check was lost', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    let fail = true;
    const fetch = fakeAPI({ get: () => (fail ? json({ error: 'INTERNAL' }, 500) : json({ share: null })) });
    setup(fetch, { queryClient });
    await waitFor(() => expect(warn).toHaveBeenCalledOnce());

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
    warn.mockRestore();
  });

  /** Requests answered one by one: `next(method)` waits for the oldest one of that method still out. */
  const steppedAPI = () => {
    let out: readonly { readonly method: string; readonly answer: (response: Response) => void }[] = [];
    const fetch = vi.fn<ApiFetch>(
      async (_input, init) =>
        new Promise<Response>((resolve) => {
          out = [...out, { method: init?.method ?? 'GET', answer: resolve }];
        }),
    );
    const next = async (method: string, response: Response): Promise<void> => {
      await waitFor(() => expect(out.map((request) => request.method)).toContain(method));
      const request = out.find((candidate) => candidate.method === method);
      out = out.filter((candidate) => candidate !== request);
      await act(async () => request?.answer(response));
    };
    return { fetch, next, outstanding: () => out.map((request) => request.method) };
  };

  /** The reader confirms a revoke, leaves before it answers and comes back: the page shows the link again and checks it. */
  const revokeLeaveAndReturn = async (fetch: ApiFetch, queryClient: QueryClient) => {
    const first = render(appOf(fetch, queryClient));
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    first.unmount();
    render(appOf(fetch, queryClient));
  };

  it('does not take the old link for the answer of a check that an earlier visit cancelled when its revoke answered', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    await revokeLeaveAndReturn(fetch, queryClient);
    expect(await offeredOnce(true)).toEqual(PUBLIC);

    await next('DELETE', json({ revoked: { threadID: THREAD_ID } }));
    fetch.mockImplementation(async () => json({ share: null }));
    // Whatever read is still out by now left after the revoke was answered, or is dropped.
    while (outstanding().includes('GET')) await next('GET', json({ share: null }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
    expect(statusOf(queryClient)).toBeNull();
  });

  it('does the same for the first read of the status, when the cache holds a link under a failed read', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    const first = render(appOf(fetch, queryClient));
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    first.unmount();
    while (outstanding().includes('GET')) await next('GET', json({ error: 'INTERNAL' }, 500));
    await queryClient.prefetchQuery({ ...threadShareQueryOptions(createApiClient(fakeAPI({ get: () => json({ error: 'INTERNAL' }, 500) })), THREAD_ID) });
    render(appOf(fetch, queryClient));
    expect(screen.queryAllByRole('button')).toEqual([]);

    await next('DELETE', json({ revoked: { threadID: THREAD_ID } }));
    while (outstanding().includes('GET')) await next('GET', json({ share: null }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
  });

  it.each<[string, Response, { readonly url: string } | null]>([
    ['answered', json({ revoked: { threadID: THREAD_ID } }), null],
    ['lost, but the link had ended', json({ error: 'STORAGE_UNAVAILABLE' }, 503), null],
    ['refused', json({ error: 'STORAGE_UNAVAILABLE' }, 503), { url: URL_ }],
  ])('reads the status again when the revoke of an earlier visit is over after its own check: %s (issue #109)', async (_name, answer, now) => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    await revokeLeaveAndReturn(fetch, queryClient);
    while (outstanding().includes('GET')) await next('GET', json({ share: { url: URL_ } }));
    expect(outstanding()).toEqual(['DELETE']);

    await next('DELETE', answer);
    await next('GET', json({ share: now }));

    expect(await offeredOnce(now !== null)).toEqual(now === null ? PRIVATE : PUBLIC);
  });

  it.each([
    ['answered', json({ share: { url: URL_ } })],
    ['lost', json({ error: 'STORAGE_UNAVAILABLE' }, 503)],
  ])('reads the status again when the publish of an earlier visit is over after its own check: %s (issue #109)', async (_name, answer) => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const { fetch, next, outstanding } = steppedAPI();
    const first = render(appOf(fetch, queryClient));
    await choose('外部に公開');
    first.unmount();
    setup(fetch, { queryClient });
    while (outstanding().includes('GET')) await next('GET', json({ share: null }));
    expect(outstanding()).toEqual(['POST']);

    await next('POST', answer);
    await next('GET', json({ share: { url: URL_ } }));

    expect(await offeredOnce(true)).toEqual(PUBLIC);
  });

  it('does not offer the link an earlier visit revoked, even when the read after it fails (issue #167)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    await revokeLeaveAndReturn(fetch, queryClient);
    while (outstanding().includes('GET')) await next('GET', json({ share: { url: URL_ } }));
    expect(await offeredOnce(true)).toEqual(PUBLIC);

    await next('DELETE', json({ revoked: { threadID: THREAD_ID } }));
    await next('GET', json({ error: 'INTERNAL' }, 500));

    expect(outstanding()).toEqual([]);
    expect(await offeredOnce(false)).toEqual(PRIVATE);
    warn.mockRestore();
  });

  it('leaves the link behind when the dialog open on it is cancelled after an earlier visit revoked it (issue #167)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    await revokeLeaveAndReturn(fetch, queryClient);
    while (outstanding().includes('GET')) await next('GET', json({ share: { url: URL_ } }));
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');

    await next('DELETE', json({ revoked: { threadID: THREAD_ID } }));
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    await next('GET', json({ error: 'INTERNAL' }, 500));

    expect(outstanding()).toEqual([]);
    expect(await offeredOnce(false)).toEqual(PRIVATE);
    warn.mockRestore();
  });

  it('leaves the link behind when its own revoke, sent after the earlier one ended it, fails (issue #167)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    await revokeLeaveAndReturn(fetch, queryClient);
    while (outstanding().includes('GET')) await next('GET', json({ share: { url: URL_ } }));
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    expect(outstanding()).toEqual(['DELETE']);

    await next('DELETE', json({ revoked: { threadID: THREAD_ID } }));
    await next('DELETE', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }));
    await next('GET', json({ error: 'INTERNAL' }, 500));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
    warn.mockRestore();
  });

  it('keeps the link when neither the revoke of an earlier visit nor the read after it was answered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    await revokeLeaveAndReturn(fetch, queryClient);
    while (outstanding().includes('GET')) await next('GET', json({ share: { url: URL_ } }));

    await next('DELETE', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    await next('GET', json({ error: 'INTERNAL' }, 500));

    expect(outstanding()).toEqual([]);
    expect(await offeredOnce(true)).toEqual(PUBLIC);
    warn.mockRestore();
  });

  /** The reader publishes, leaves before the answer and comes back; every read so far found no link. */
  const publishLeaveAndReturn = async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const api = steppedAPI();
    const first = render(appOf(api.fetch, queryClient));
    await choose('外部に公開');
    first.unmount();
    setup(api.fetch, { queryClient });
    while (api.outstanding().includes('GET')) await api.next('GET', json({ share: null }));
    expect(api.outstanding()).toEqual(['POST']);
    return { ...api, queryClient };
  };

  it('finds on focus the link of a publish that reached the server after the read behind its failure (issue #120)', async () => {
    const { next } = await publishLeaveAndReturn();
    await next('POST', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    await next('GET', json({ share: null }));
    expect(await offeredOnce(false)).toEqual(PRIVATE);

    fireEvent.focus(window);
    await next('GET', json({ share: { url: URL_ } }));

    expect(await offeredOnce(true)).toEqual(PUBLIC);
  });

  it('finds on focus the link of a publish it gave up on that landed after a later revoke (issue #120)', async () => {
    let live: { readonly url: string } | null = { url: URL_ };
    const fetch = fakeAPI({
      get: () => json({ share: live }),
      del: () => {
        live = null;
        return json({ revoked: { threadID: THREAD_ID } });
      },
    });
    setup(fetch);
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    expect(await offeredOnce(false)).toEqual(PRIVATE);

    live = { url: 'https://share.example/s/late' };
    fireEvent.focus(window);

    expect(await offeredOnce(true)).toEqual(PUBLIC);
  });

  it('shows the link an earlier visit published even when the read of it fails (issue #120)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { next, outstanding } = await publishLeaveAndReturn();

    await next('POST', json({ share: { url: URL_ } }));
    await next('GET', json({ error: 'INTERNAL' }, 500));

    expect(outstanding()).toEqual([]);
    expect(await offeredOnce(true)).toEqual(PUBLIC);
    warn.mockRestore();
  });

  it.each([
    ['answered', json({ share: { url: URL_ } })],
    ['lost', json({ error: 'STORAGE_UNAVAILABLE' }, 503)],
  ])('marks the published list as out of date once a publish is over, though its control has left: %s (issue #120)', async (_name, answer) => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    queryClient.setQueryData(sharesKey, { kind: 'listed', shares: [], truncated: false });
    const { fetch, next } = steppedAPI();
    const page = render(appOf(fetch, queryClient));
    await choose('外部に公開');
    page.unmount();
    expect(queryClient.getQueryState(sharesKey)?.isInvalidated).toBe(false);

    await next('POST', answer);

    await waitFor(() => expect(queryClient.getQueryState(sharesKey)?.isInvalidated).toBe(true));
  });

  describe('after a refused read of the status (issue #141)', () => {
    const REFUSED_AT = 1_700_000_000_000;
    const refused = () => new Response(JSON.stringify({ error: 'RATE_LIMITED' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '60' } });

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(Date, 'now').mockReturnValue(REFUSED_AT);
      return () => vi.restoreAllMocks();
    });

    const waited = () => vi.mocked(Date.now).mockReturnValue(REFUSED_AT + 60_001);
    const settle = async () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

    it('waits for Retry-After on focus, and reads it then', async () => {
      const fetch = fakeAPI({ get: refused });
      setup(fetch);
      await waitFor(() => expect(methods(fetch)).toEqual(['GET']));
      await settle();

      fireEvent.focus(window);
      await settle();
      expect(methods(fetch)).toEqual(['GET']);

      waited();
      fireEvent.focus(window);
      await waitFor(() => expect(methods(fetch)).toEqual(['GET', 'GET']));
    });

    it('waits on mount too, when it was the loader that was refused', async () => {
      const fetch = fakeAPI({ get: refused });
      const queryClient = await loaded(fetch);
      setup(fetch, { queryClient });
      await settle();
      expect(methods(fetch)).toEqual([]);

      waited();
      fireEvent.focus(window);
      await waitFor(() => expect(methods(fetch)).toEqual(['GET']));
    });

    it('waits behind a failed publish', async () => {
      const { next, outstanding } = await publishLeaveAndReturn();
      fireEvent.focus(window);
      await next('GET', refused());

      await next('POST', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
      await settle();

      expect(outstanding()).toEqual([]);
    });
  });

  it('shows the thread as public when the answer to its publish was lost, and not by a check that left before it (issue #109)', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const { fetch, next, outstanding } = steppedAPI();
    setup(fetch, { queryClient });
    await choose('外部に公開');
    await waitFor(() => expect(outstanding()).toEqual(['GET', 'POST']));

    await next('POST', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    expect((await screen.findByRole('alert')).textContent).toBe('公開できませんでした。もう一度押してください');
    // The oldest one left before the POST.
    await next('GET', json({ share: null }));
    await next('GET', json({ share: { url: URL_ } }));

    expect(await offeredOnce(true)).toEqual(PUBLIC);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can still stop the link when the publish of an earlier visit is never answered', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
    let live: { readonly url: string } | null = null;
    const fetch = vi.fn<ApiFetch>(async (_input, init) => {
      switch (init?.method) {
        case 'POST':
          live = { url: URL_ };
          return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError'))));
        case 'DELETE':
          live = null;
          return json({ revoked: { threadID: THREAD_ID } });
        default:
          return json({ share: live });
      }
    });
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const first = render(appOf(fetch, queryClient));
    await choose('外部に公開');
    await waitFor(() => expect(methods(fetch)).toContain('POST'));
    first.unmount();
    setup(fetch, { queryClient });
    expect(await offeredOnce(true)).toEqual(PUBLIC);
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    await act(async () => limit.abort());

    expect(await offeredOnce(false)).toEqual(PRIVATE);
    expect(methods(fetch)).toContain('DELETE');
    timeout.mockRestore();
  });

  it('reads nothing more for its own publish or revoke than before', async () => {
    let live: { readonly url: string } | null = null;
    const fetch = fakeAPI({
      get: () => json({ share: live }),
      post: () => {
        live = { url: URL_ };
        return json({ share: live });
      },
      del: () => {
        live = null;
        return json({ revoked: { threadID: THREAD_ID } });
      },
    });
    setup(fetch);
    await choose('外部に公開');
    await screen.findByText('コピーしました');
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
    expect(methods(fetch)).toEqual(['GET', 'POST', 'DELETE', 'GET']);
  });

  it('stays public when an earlier visit published the thread while this one was checking the old status', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: null }) }));
    const { fetch, next, outstanding } = steppedAPI();
    const first = render(appOf(fetch, queryClient));
    await next('GET', json({ share: null }));
    await choose('外部に公開');
    first.unmount();
    setup(fetch, { queryClient });
    await waitFor(() => expect(outstanding().toSorted()).toEqual(['GET', 'POST']));

    await next('POST', json({ share: { url: URL_ } }));
    while (outstanding().includes('GET')) await next('GET', json({ share: { url: URL_ } }));

    expect(await offeredOnce(true)).toEqual(PUBLIC);
  });

  it('does not let the check that an earlier visit sent again just before a lost revoke bring the ended link back', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    const first = render(appOf(fetch, queryClient));
    await waitFor(() => expect(outstanding()).toEqual(['GET']));
    first.unmount();
    setup(fetch, { queryClient });
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    await waitFor(() => expect(outstanding()).toEqual(['GET', 'GET', 'DELETE']));
    // The server ended the link, and the answer was lost on the way back.
    await next('DELETE', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    // Both left before the DELETE.
    await next('GET', json({ share: { url: URL_ } }));
    await next('GET', json({ share: { url: URL_ } }));
    while (outstanding().includes('GET')) await next('GET', json({ share: null }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
  });

  it('does not let a check that left before a lost revoke bring the ended link back', async () => {
    const queryClient = await loaded(fakeAPI({ get: () => json({ share: { url: URL_ } }) }));
    const { fetch, next, outstanding } = steppedAPI();
    setup(fetch, { queryClient });
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    // The server ended the link, and the answer was lost on the way back.
    await next('DELETE', json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    await next('GET', json({ share: { url: URL_ } }));
    while (outstanding().includes('GET')) await next('GET', json({ share: null }));

    expect(await offeredOnce(false)).toEqual(PRIVATE);
  });

  it.each([
    ['ended the link', null, false],
    ['never got the request', { url: URL_ }, true],
  ])('reads a checked link again when its revoke got no answer and the dialog is cancelled: the server %s', async (_name, now, isPublic) => {
    let live: { readonly url: string } | null = { url: URL_ };
    const fetch = fakeAPI({
      get: () => json({ share: live }),
      del: () => {
        live = now;
        return json({ error: 'STORAGE_UNAVAILABLE' }, 503);
      },
    });
    setup(fetch);
    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '公開をやめる' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));

    await waitFor(() => expect(methods(fetch)).toEqual(['GET', 'DELETE', 'GET']));
    expect(await offeredOnce(isPublic)).toEqual(isPublic ? PUBLIC : PRIVATE);
  });

  it('keeps a listed link as it is when its dialog is cancelled, and reads no status', async () => {
    const fetch = fakeAPI({ get: () => json({ share: null }) });
    render(appOf(fetch, newQueryClient(), <ListedHarness />));

    await choose('公開をやめる');
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await act(async () => Promise.resolve());
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['公開URLをコピー', 'スレの操作']);
    expect(await offered()).toEqual(['公開をやめる']);
    expect(methods(fetch)).toEqual([]);
  });
});
