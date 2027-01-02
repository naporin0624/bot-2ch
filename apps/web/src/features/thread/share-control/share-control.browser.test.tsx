import type { PostNo } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { RouterProvider } from 'react-aria-components';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page as browser, userEvent, type Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { THREAD_ID, thread, visiblePost } from '../../../server/domain.fixture';
import type { ThreadPosts } from '../../../server/services/types';
import * as siteStyles from '../../../components/site-layout/styles.css';
import '../../../styles.css';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { threadShareQueryOptions } from '../../api/queries';
import { routerHref, routerNavigate } from '../../route/router-href';
import { threadPostsKey, type ThreadPostsData } from '../cache';
import { ThreadView } from '../thread-view';
import { DEFAULT_VIEW_POLICY, type ViewPolicy, ViewPolicyProvider } from '../../share/view-policy';

/**
 * The main host's page without the thread's WebSocket: the test server never answers its handshake, and WebKit holds
 * every later WebSocket to the same host (the next test file's connection to vitest) behind one still connecting.
 */
const STILL: ViewPolicy = { ...DEFAULT_VIEW_POLICY, live: false };

// The publish control in the real thread header (Panda stylesheet, Chromium and WebKit): a phone-width row, the
// confirm dialog over the fixed Latest button, and where focus goes when one set of buttons replaces the other.

const URL_ = 'https://share.example/s/token';
const LONG_TITLE = '長いスレタイ'.repeat(6);

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const head: ThreadPosts = {
  thread: { ...thread, title: LONG_TITLE, postCount: 1 },
  posts: [{ ...visiblePost, no: 1 as PostNo }],
  nextAfterNo: null,
  nextBeforeNo: null,
};

const useHref = (href: string): string => routerHref(href, (to) => `/news/abc/${to}`);
const navigate = async (href: string): Promise<void> =>
  routerNavigate(href, async (to) => {
    throw new Error(`unexpected route change to ${to}`);
  });

const NOW: Promise<void> = Promise.resolve();

/** What an earlier visit left in the cache, and when the read that checks it answers. */
type Cached = { readonly share: { readonly url: string } | null; readonly beforeCheck: Promise<void>; readonly isAdmin?: boolean; readonly refusal?: Refusal };
/** The status read that gets an error instead of an answer: every one, or those after a revoke. */
type Refusal = { readonly status: number; readonly code: string; readonly from: 'start' | 'revoke'; readonly after?: Promise<void> };

/** A share endpoint that remembers publish and revoke, starting from `initial`; it publishes after `beforePublish`. */
const setup = async (initial: string | null, beforePublish: Promise<void> = NOW, cached?: Cached) => {
  let share = initial;
  let refusal = cached?.refusal?.from === 'start' ? cached.refusal : undefined;
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/api/viewer')) return json({ admin: cached?.isAdmin ?? false });
    if (url.endsWith('/api/topics')) return json({ now: 1, topics: [] });
    if (!url.endsWith('/share')) return json(head);
    if (init?.method === 'POST') {
      await beforePublish;
      share = URL_;
    }
    if (init?.method === 'DELETE') {
      share = null;
      refusal = cached?.refusal;
    }
    if (init?.method === undefined || init.method === 'GET') {
      await cached?.beforeCheck;
      await refusal?.after;
      if (refusal !== undefined) return json({ error: refusal.code }, refusal.status);
    }
    return json({ share: share === null ? null : { url: share } });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const data: ThreadPostsData = { pages: [head], pageParams: [{ kind: 'head' }] };
  queryClient.setQueryData(threadPostsKey(THREAD_ID), data);
  if (cached !== undefined) queryClient.setQueryData(threadShareQueryOptions(createApiClient(fetch), THREAD_ID).queryKey, cached.share);
  await render(
    <RouterProvider navigate={navigate} useHref={useHref}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={createApiClient(fetch)}>
          <ViewPolicyProvider policy={STILL}>
            <div className={siteStyles.root}>
              <Suspense>
                <ThreadView threadID={THREAD_ID} />
              </Suspense>
            </div>
          </ViewPolicyProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </RouterProvider>,
  );
};

// WebKit under Playwright sometimes drops a pointer click on the test frame: focus + Enter reaches the control directly.
const press = async (control: Locator): Promise<void> => {
  await expect.element(control).toBeVisible();
  control.element().focus();
  await userEvent.keyboard('{Enter}');
};

/** From the thread's ⋯ menu. */
const choose = async (name: string): Promise<void> => {
  await press(browser.getByRole('button', { name: 'スレの操作' }));
  await press(browser.getByRole('menuitem', { name }));
};

/** The computed z-index, `auto` (or an invalid value the browser dropped) as 0. */
const zOf = (element: Element): number => {
  const value = Number(getComputedStyle(element).zIndex);
  return Number.isNaN(value) ? 0 : value;
};

/** The fixed scrim the dialog sits in (react-aria's ModalOverlay). */
const overlayOf = (element: Element): Element | null => {
  const parent = element.parentElement;
  if (parent === null || getComputedStyle(parent).position === 'fixed') return parent;
  return overlayOf(parent);
};

const centreOf = (rect: DOMRect): number => rect.top + rect.height / 2;

const rectOf = (locator: Locator): DOMRect => locator.element().getBoundingClientRect();

afterEach(async () => {
  await browser.viewport(1280, 800);
});

describe('ShareControl in the thread header', () => {
  it('fits a phone-width header: the title keeps its width, nothing scrolls sideways', async () => {
    await browser.viewport(360, 740);
    await setup(URL_);

    await expect.element(browser.getByText('公開中')).toBeVisible();
    const title = browser.getByRole('heading', { level: 1 }).element().getBoundingClientRect();
    expect(title.width).toBeGreaterThan(200);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(document.documentElement.clientWidth);
    for (const name of ['共有', 'スレの操作']) {
      expect(browser.getByRole('button', { name }).element().getBoundingClientRect().right).toBeLessThanOrEqual(360);
    }
  });

  it('keeps the focus on the menu button while the thread is published and after', async () => {
    let answer: () => void = () => undefined;
    await setup(null, new Promise<void>((resolve) => (answer = resolve)));
    const menu = browser.getByRole('button', { name: 'スレの操作' });

    await choose('外部に公開');

    await expect.element(menu).toHaveAttribute('data-pending', 'true');
    await expect.element(menu).toHaveFocus();
    answer();
    await expect.element(browser.getByText('公開中')).toBeVisible();
    await expect.element(menu).not.toHaveAttribute('data-pending');
    await expect.element(menu).toHaveFocus();
  });

  const LINK = { url: URL_ };
  const menuButton = () => browser.getByRole('button', { name: 'スレの操作' });
  const item = (name: string) => browser.getByRole('menuitem', { name });
  /** The page of an earlier status, `share`, and what lets the check answer that it is `now`. */
  const setupChecked = async (share: Cached['share'], now: string | null, isAdmin = false, refusal?: Refusal): Promise<() => void> => {
    let answer: () => void = () => undefined;
    const beforeCheck = new Promise<void>((resolve) => (answer = resolve));
    await setup(now, NOW, { share, beforeCheck, isAdmin, refusal });
    await expect.element(menuButton()).toBeVisible();
    return () => answer();
  };

  it.each([
    ['published', null, URL_, 1],
    ['revoked', LINK, null, 0],
  ])('keeps the focus on the same menu button when the thread turns out to be %s elsewhere', async (_name, share, now, badges) => {
    const answer = await setupChecked(share, now);
    const button = menuButton().element();
    menuButton().element().focus();
    await expect.element(menuButton()).toHaveFocus();

    answer();

    await expect.poll(() => browser.getByText('公開中').elements().length).toBe(badges);
    expect(menuButton().element()).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it.each(['共有', undefined])('leaves the focus where it is when the menu button did not have it (%s)', async (held) => {
    const answer = await setupChecked(null, URL_);
    // The reader was on the menu button before, and left it.
    menuButton().element().focus();
    menuButton().element().blur();
    if (held !== undefined) browser.getByRole('button', { name: held }).element().focus();
    const before = document.activeElement;

    answer();

    await expect.element(browser.getByText('公開中')).toBeVisible();
    expect(document.activeElement).toBe(before);
  });

  it.each([
    ['published', null, URL_, '外部に公開', '公開URLをコピー'],
    ['revoked', LINK, null, '公開URLをコピー', '外部に公開'],
    ['revoked', LINK, null, '公開をやめる', '外部に公開'],
  ])('keeps the keyboard in the open menu when the thread turns out to be %s elsewhere and the item that had it is replaced (%#)', async (_name, share, now, held, next) => {
    const answer = await setupChecked(share, now);
    await press(menuButton());
    await expect.element(item(held)).toBeVisible();
    item(held).element().focus();
    await expect.element(item(held)).toHaveFocus();

    answer();

    await expect.element(item(next)).toBeVisible();
    await expect.element(item(held)).not.toBeInTheDocument();
    await expect.poll(() => browser.getByRole('menu').element().contains(document.activeElement)).toBe(true);
    await userEvent.keyboard('{ArrowDown}');
    await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('menuitem');
    await userEvent.keyboard('{Escape}');
    await expect.element(browser.getByRole('menu')).not.toBeInTheDocument();
    await expect.element(menuButton()).toHaveFocus();
  });

  it('keeps the focus on スレを削除 when the items above it are replaced', async () => {
    const answer = await setupChecked(LINK, null, true);
    await press(menuButton());
    await expect.element(item('スレを削除')).toBeVisible();
    item('スレを削除').element().focus();

    answer();

    await expect.element(item('外部に公開')).toBeVisible();
    await expect.element(item('スレを削除')).toHaveFocus();
  });

  /**
   * The closed menu gives the focus back in a frame of its own, and takes the turn of a dialog closed before that
   * frame came. Frames run in the order they were asked for, so one asked for after the menu has gone comes later.
   */
  const menuSettled = async (): Promise<void> => {
    await expect.element(browser.getByRole('menu')).not.toBeInTheDocument();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  };

  /** Holds back the animation frames, in which react-aria gives the focus back, until the returned call. */
  const holdFrames = (): (() => void) => {
    let held: readonly { readonly id: number; readonly callback: FrameRequestCallback }[] = [];
    let lastID = 0;
    const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      lastID -= 1;
      held = [...held, { id: lastID, callback }];
      return lastID;
    });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      held = held.filter((frame) => frame.id !== id);
    });
    return () => {
      request.mockRestore();
      cancel.mockRestore();
      for (const { callback } of held) requestAnimationFrame(callback);
    };
  };

  const NO_HOST: Refusal = { status: 503, code: 'SHARE_UNAVAILABLE', from: 'start' };
  const READ_FAILS: Refusal = { status: 500, code: 'INTERNAL', from: 'revoke' };
  const shareButton = () => browser.getByRole('button', { name: '共有', exact: true });

  it('moves the focus to 共有 when the check answers that nothing can be published and the focused menu button goes', async () => {
    const answer = await setupChecked(LINK, URL_, false, NO_HOST);
    menuButton().element().focus();

    answer();

    await expect.element(menuButton()).not.toBeInTheDocument();
    await expect.element(shareButton()).toHaveFocus();
  });

  it('moves the focus to 共有 when the status cannot be read after a revoke and the menu button goes', async () => {
    const answer = await setupChecked(LINK, URL_, false, READ_FAILS);
    answer();
    await choose('公開をやめる');

    await press(browser.getByRole('button', { name: '公開をやめる' }));

    await expect.element(menuButton()).not.toBeInTheDocument();
    await expect.element(shareButton()).toHaveFocus();
  });

  it('moves the focus to 共有 when the menu button goes before the dialog has given the focus back to it', async () => {
    const answer = await setupChecked(LINK, URL_, false, READ_FAILS);
    answer();
    await choose('公開をやめる');
    await expect.element(browser.getByRole('button', { name: 'キャンセル' })).toHaveFocus();
    await menuSettled();
    const releaseFrames = holdFrames();

    try {
      await press(browser.getByRole('button', { name: '公開をやめる' }));
      await expect.poll(() => browser.getByRole('button', { name: 'スレの操作', includeHidden: true }).elements().length).toBe(0);
    } finally {
      releaseFrames();
    }

    await expect.element(shareButton()).toHaveFocus();
  });

  it('leaves the focus with a reader who went elsewhere before the dialog gave it back', async () => {
    let refuse: () => void = () => undefined;
    const after = new Promise<void>((resolve) => (refuse = resolve));
    const answer = await setupChecked(LINK, URL_, false, { ...READ_FAILS, after });
    answer();
    await choose('公開をやめる');
    await expect.element(browser.getByRole('button', { name: 'キャンセル' })).toHaveFocus();
    await menuSettled();
    const elsewhere = browser.getByRole('button', { name: '最新へ' });
    const releaseFrames = holdFrames();

    try {
      await press(browser.getByRole('button', { name: '公開をやめる' }));
      await expect.element(browser.getByRole('alertdialog')).not.toBeInTheDocument();
      elsewhere.element().focus();
    } finally {
      releaseFrames();
    }
    refuse();

    await expect.element(menuButton()).not.toBeInTheDocument();
    await expect.element(elsewhere).toHaveFocus();
  });

  it('moves the focus to 共有 when the open menu goes', async () => {
    const answer = await setupChecked(LINK, URL_, false, NO_HOST);
    await press(menuButton());
    await expect.element(item('公開をやめる')).toBeVisible();

    answer();

    await expect.element(browser.getByRole('menu')).not.toBeInTheDocument();
    await expect.element(shareButton()).toHaveFocus();
  });

  it('leaves the focus where it is when the menu button that goes did not have it', async () => {
    const answer = await setupChecked(LINK, URL_, false, NO_HOST);
    menuButton().element().focus();
    menuButton().element().blur();

    answer();

    await expect.element(menuButton()).not.toBeInTheDocument();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(document.body);
  });

  it.each(['before', 'after'] as const)('gives the focus back to the menu button on キャンセル when the check answers %s react-aria does so', async (order) => {
    const answer = await setupChecked(LINK, null);
    await choose('公開をやめる');
    await expect.element(browser.getByRole('button', { name: 'キャンセル' })).toHaveFocus();
    await menuSettled();
    const button = menuButton().element();
    let isPublicAtFocus: readonly boolean[] = [];
    button.addEventListener('focus', () => {
      isPublicAtFocus = [...isPublicAtFocus, document.body.textContent.includes('公開中')];
    });
    const releaseFrames = order === 'before' ? holdFrames() : () => undefined;

    try {
      await userEvent.keyboard('{Enter}');
      if (order === 'after') await vi.waitUntil(() => document.activeElement === button);
      answer();
      await expect.poll(() => browser.getByText('公開中').elements().length).toBe(0);
    } finally {
      releaseFrames();
    }

    await expect.element(menuButton()).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).toBe(button);
    expect(isPublicAtFocus).toEqual([order === 'after']);
  });

  it('covers Latest with the dialog, focuses キャンセル, and gives the focus back to the menu button after the revoke', async () => {
    await setup(URL_);

    await choose('公開をやめる');
    const dialog = browser.getByRole('alertdialog');
    await expect.element(dialog).toBeVisible();
    await expect.element(browser.getByRole('button', { name: 'キャンセル' })).toHaveFocus();
    const latest = document.querySelector('button[aria-label="最新へ"]')?.getBoundingClientRect();
    const top = latest === undefined ? null : document.elementFromPoint(latest.x + latest.width / 2, latest.y + latest.height / 2);
    expect(top?.closest('button[aria-label="最新へ"]')).toBeNull();
    // Above Latest in any layout, not only in this one: the scrim's z-index outranks the fixed button's.
    const scrim = overlayOf(dialog.element());
    const latestButton = document.querySelector('button[aria-label="最新へ"]');
    expect(scrim === null ? Number.NaN : zOf(scrim)).toBeGreaterThan(latestButton === null ? Number.NaN : zOf(latestButton));

    await press(dialog.getByRole('button', { name: '公開をやめる' }));

    await expect.element(browser.getByRole('button', { name: 'スレの操作' })).toHaveFocus();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it.each([320, 1280])('puts 公開中 and the buttons on one line over the title, which has the whole width, at %i px', async (width) => {
    await browser.viewport(width, 740);
    await setup(URL_);
    await expect.element(browser.getByText('公開中')).toBeVisible();

    const title = rectOf(browser.getByRole('heading', { level: 1 }));
    const line = [browser.getByText('公開中'), ...['共有', 'スレの操作'].map((name) => browser.getByRole('button', { name }))].map(rectOf);

    expect(line.filter((rect) => Math.abs(centreOf(rect) - centreOf(line[0] ?? new DOMRect())) > 1)).toEqual([]);
    expect(line.filter((rect) => rect.bottom > title.top)).toEqual([]);
    expect(title.width).toBe(rectOf(browser.getByRole('article').first()).width);
  });

  it('draws the header buttons as 28 px squares under a mouse', async () => {
    await setup(URL_);

    await expect.element(browser.getByText('公開中')).toBeVisible();
    for (const name of ['共有', 'スレの操作']) {
      const rect = rectOf(browser.getByRole('button', { name }));
      expect([rect.width, rect.height]).toEqual([28, 28]);
    }
  });

  it('names the focused icon in a tooltip', async () => {
    await setup(URL_);
    const share = browser.getByRole('button', { name: '共有' });
    await expect.element(share).toBeVisible();
    browser.getByRole('button', { name: '最新へ' }).element().focus();

    await userEvent.tab();

    await expect.element(share).toHaveFocus();
    await expect.element(browser.getByRole('tooltip')).toHaveTextContent('共有');
  });

  it('starts the clipboard write inside the press, while the publish is still on its way', async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let written: readonly { readonly active: boolean; readonly text: string }[] = [];
    // Only a real activation lets the write through: the state is read where the browser would judge it.
    const write = async ([item]: readonly ClipboardItem[]): Promise<void> => {
      const active = navigator.userActivation.isActive;
      answer();
      const blob = await item?.getType('text/plain');
      written = [...written, { active, text: (await blob?.text()) ?? '' }];
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write, writeText: async () => Promise.reject(new Error('late')) } });
    try {
      await setup(null, answered);
      await choose('外部に公開');

      await expect.element(browser.getByText('公開中')).toBeVisible();
      await expect.element(browser.getByText('コピーしました')).toBeVisible();
      expect(written).toEqual([{ active: true, text: URL_ }]);
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
