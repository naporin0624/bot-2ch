import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { type ReactNode, Suspense, useCallback, useState } from 'react';
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { ErrorBoundary } from 'react-error-boundary';
import { useApiClient } from '../../api/api-context';
import { postQueryOptions } from '../../api/queries';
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

/** The URL keeps the post's hash (a link to it, and the browser's back), like the plain anchor without JS. */
const pushPostHash = (no: number): void => window.history.pushState(null, '', `#${postElementID(no)}`);

/**
 * In-page link to the post: closes the popover first, then moves once the popover has given focus back (so its
 * focus restore does not scroll back). The thread view scrolls and focuses, reading the post first if needed.
 */
const JumpLink = ({ no, onClose }: { readonly no: PostNo; readonly onClose: () => void }) => {
  const jumpToPost = useJumpToPost();
  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      onClose();
      window.setTimeout(() => {
        pushPostHash(no);
        jumpToPost(no);
      }, 0);
    },
    [no, onClose, jumpToPost],
  );
  return (
    // An in-page fragment, not a route: a plain anchor keeps the router out of it (and works without JS).
    <a className={styles.jump} href={`#${postElementID(no)}`} onClick={handleClick} lang="en">
      Go to post {no}
    </a>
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
  const [isOpen, setOpen] = useState(false);
  const handleClose = useCallback(() => setOpen(false), []);
  // The visible `>>N` is the accessible name (WCAG 2.5.3); DialogTrigger adds aria-haspopup / aria-expanded.
  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={setOpen}>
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
