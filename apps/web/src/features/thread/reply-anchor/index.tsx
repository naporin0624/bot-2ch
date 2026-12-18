import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { type ReactNode, Suspense, useCallback, useState } from 'react';
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { ErrorBoundary } from 'react-error-boundary';
import { useApiClient } from '../../api/api-context';
import { postQueryOptions } from '../../api/queries';
import { postElementID } from '../../markdown/reply-anchor';
import { findLoadedPost, threadPostsKey, type ThreadPostsData } from '../cache';
import { PostItem } from '../post-item';
import { useThreadID } from '../thread-context';
import * as styles from './styles.css';

/** The post an anchor points at: from the loaded pages when it is there, else GET /api/threads/:id/posts/:no. */
const PreviewPost = ({ threadID, no }: { readonly threadID: ThreadID; readonly no: PostNo }) => {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { data: post } = useSuspenseQuery({
    ...postQueryOptions(client, threadID, no),
    initialData: () => findLoadedPost(queryClient.getQueryData<ThreadPostsData>(threadPostsKey(threadID)), no),
  });
  return <PostItem threadID={threadID} post={post} anchor={ReplyAnchor} variant="preview" />;
};

const PreviewSkeleton = () => <p className={styles.status}>読み込み中…</p>;
const PreviewError = () => <p className={styles.status}>このレスは読み込めませんでした</p>;

/** `>>N`: press or hover to preview the post in a popover; the popover links to the post itself (design spec §7). */
export const ReplyAnchor = ({ no, children }: { readonly no: PostNo; readonly children: ReactNode }) => {
  const threadID = useThreadID();
  const [isOpen, setOpen] = useState(false);
  const handleHoverStart = useCallback(() => setOpen(true), []);
  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={setOpen}>
      <Button className={styles.anchor} onHoverStart={handleHoverStart} aria-label={`レス ${no} を表示`}>
        {children}
      </Button>
      <Popover className={styles.popover} placement="top start" offset={4}>
        <Dialog className={styles.dialog} aria-label={`レス ${no}`}>
          <ErrorBoundary fallback={<PreviewError />}>
            <Suspense fallback={<PreviewSkeleton />}>
              <PreviewPost threadID={threadID} no={no} />
            </Suspense>
          </ErrorBoundary>
          {/* An in-page fragment, not a route: a plain anchor keeps the router out of it. */}
          <a className={styles.jump} href={`#${postElementID(no)}`}>
            レス {no} へ移動
          </a>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
};
