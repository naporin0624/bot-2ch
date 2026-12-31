import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, Suspense, useCallback, useState } from 'react';
import { Button, Dialog, DialogTrigger, Link, Popover, type PressEvent } from 'react-aria-components';
import { ErrorBoundary } from 'react-error-boundary';
import { useApiClient } from '../../api/api-context';
import { postQueryKey, postQueryOptions } from '../../api/queries';
import { refetchUnlessWaiting } from '../../api/query-client';
import { MAX_PREVIEW_CHARS } from '../../markdown/highlight/budget';
import { postElementID } from '../../markdown/reply-anchor';
import { findLoadedPost, threadPostsKey, type ThreadPostsData } from '../cache';
import { PostItem } from '../post-item';
import { useJumpToPost, useThreadID } from '../thread-context';
import * as styles from './styles.css';

/** The post an anchor points at: from the loaded pages when it is there, else GET /api/threads/:id/posts/:no. */
const PreviewPost = ({ threadID, no }: { readonly threadID: ThreadID; readonly no: PostNo }) => {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { data: post } = useSuspenseQuery({
    ...postQueryOptions(client, threadID, no),
    initialData: () => findLoadedPost(queryClient.getQueryData<ThreadPostsData>(threadPostsKey(threadID)), no),
  });
  return <PostItem threadID={threadID} post={post} anchor={ReplyAnchor} variant="preview" highlightChars={MAX_PREVIEW_CHARS} />;
};

/** The browser opens a modifier press in a new tab or window: the current page stays where it is. */
export const opensElsewhere = (event: PressEvent): boolean => event.metaKey || event.ctrlKey || event.shiftKey;

/**
 * The URL keeps the post's hash (a link to it, and the browser's back), like the plain anchor without JS. Through the
 * router, which counts its entries (戻る asks it for one to go back to); the thread view does the scrolling.
 */
export const usePushPostHash = (): ((no: number) => void) => {
  // Read only on a press: a preview drawn without a router (a test) has none.
  const router = useRouter({ warn: false });
  return useCallback((no) => void router.navigate({ to: '.', search: true, hash: postElementID(no), resetScroll: false, hashScrollIntoView: false }), [router]);
};

/**
 * In-page link to the post: closes the popover first, then moves once the popover has given focus back (so its
 * focus restore does not scroll back). The thread view scrolls and focuses, reading the post first if needed.
 */
const JumpLink = ({ no, onClose }: { readonly no: PostNo; readonly onClose: () => void }) => {
  const jumpToPost = useJumpToPost();
  const pushPostHash = usePushPostHash();
  const handlePress = useCallback(
    (event: PressEvent) => {
      if (opensElsewhere(event)) return;
      onClose();
      window.setTimeout(() => {
        pushPostHash(no);
        jumpToPost(no);
      }, 0);
    },
    [no, onClose, pushPostHash, jumpToPost],
  );
  // The app's RouterProvider takes the click (no native jump) and leaves an in-page fragment alone (router-href.ts).
  return (
    <Link className={styles.jump} href={`#${postElementID(no)}`} onPress={handlePress} lang="en">
      Go to post {no}
    </Link>
  );
};

const PreviewSkeleton = () => (
  <p className={styles.status} lang="en">
    Loading…
  </p>
);
const PreviewError = () => (
  <p className={styles.status} lang="en">
    Could not load this post.
  </p>
);

/**
 * `>>N`: press (click, tap, Enter) to preview the post in a popover that links to the post itself (design spec §7).
 * Press, not hover: a hover-opened modal popover would trap focus whenever the pointer crossed an anchor.
 */
export const ReplyAnchor = ({ no, children }: { readonly no: PostNo; readonly children: ReactNode }) => {
  const threadID = useThreadID();
  const queryClient = useQueryClient();
  const [isOpen, setOpen] = useState(false);
  // A read that failed with nothing to show stays in the cache and would show its error again: drop it, unless a refusal still asks to wait.
  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (open)
        queryClient.removeQueries({
          queryKey: postQueryKey(threadID, no),
          exact: true,
          predicate: (query) => query.state.status === 'error' && query.state.data === undefined && refetchUnlessWaiting(query),
        });
      setOpen(open);
    },
    [queryClient, threadID, no],
  );
  const handleClose = useCallback(() => setOpen(false), []);
  // The visible `>>N` is the accessible name (WCAG 2.5.3); DialogTrigger adds aria-haspopup / aria-expanded.
  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={handleOpenChange}>
      <Button className={styles.anchor}>{children}</Button>
      <Popover className={styles.popover} placement="top start" offset={4}>
        <Dialog className={styles.dialog} aria-label={`Post ${no}`}>
          <ErrorBoundary fallback={<PreviewError />}>
            <Suspense fallback={<PreviewSkeleton />}>
              <PreviewPost threadID={threadID} no={no} />
            </Suspense>
          </ErrorBoundary>
          <JumpLink no={no} onClose={handleClose} />
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
};
