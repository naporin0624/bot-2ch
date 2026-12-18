import { displayAuthor } from '@bot-2ch/domain/trip';
import { useSuspenseInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useCallback, useId, useMemo } from 'react';
import { Button } from 'react-aria-components';
import type { PostSummaryRow } from '../../../server/repositories/ports';
import { useApiClient } from '../../api/api-context';
import { tripMentionsQueryOptions, tripPostsQueryOptions } from '../../api/social';
import { formatPostedAt, isoOf } from '../../format';
import { postElementID } from '../../markdown/reply-anchor';
import * as styles from './styles.css';

const PostSummary = memo(({ post }: { readonly post: PostSummaryRow }) => {
  const params = useMemo(() => ({ board: post.board, threadId: post.threadID }), [post.board, post.threadID]);
  return (
    <li className={styles.item}>
      <Link className={styles.link} to="/$board/$threadId" params={params} hash={postElementID(post.no)}>
        {post.title} &gt;&gt;{post.no}
      </Link>
      <span className={styles.meta}>
        <span>{displayAuthor(post.author)}</span>
        <time dateTime={isoOf(post.createdAt)}>{formatPostedAt(post.createdAt)}</time>
      </span>
      <p className={styles.excerpt}>{post.excerpt}</p>
    </li>
  );
});
PostSummary.displayName = 'PostSummary';

type ListProps = {
  readonly heading: string;
  readonly empty: string;
  readonly posts: readonly PostSummaryRow[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly onMore: () => void;
};

const SummaryList = ({ heading, empty, posts, hasMore, loadingMore, onMore }: ListProps) => {
  const headingID = useId();
  return (
    <section className={styles.root} aria-labelledby={headingID}>
      <h2 className={styles.heading} id={headingID}>
        {heading}
      </h2>
      {posts.length === 0 ? <p className={styles.empty}>{empty}</p> : null}
      <ol className={styles.list}>
        {posts.map((post) => (
          <PostSummary key={post.seq} post={post} />
        ))}
      </ol>
      {hasMore ? (
        <Button className={styles.more} onPress={onMore} isPending={loadingMore} lang="en">
          {loadingMore ? 'Loading…' : 'More'}
        </Button>
      ) : null}
    </section>
  );
};

/** What the trip wrote, newest first. */
export const TripPosts = ({ trip }: { readonly trip: string }) => {
  const client = useApiClient();
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(tripPostsQueryOptions(client, trip));
  const posts = useMemo(() => data.pages.flatMap((page) => page.posts), [data]);
  const handleMore = useCallback(async () => {
    try {
      await fetchNextPage();
    } catch (error) {
      console.error('[trip] more posts', error);
    }
  }, [fetchNextPage]);
  return <SummaryList heading="Posts by this trip" empty="No posts yet." posts={posts} hasMore={hasNextPage} loadingMore={isFetchingNextPage} onMore={handleMore} />;
};

/** Posts that call the trip with @◆trip, newest first. */
export const TripMentions = ({ trip }: { readonly trip: string }) => {
  const client = useApiClient();
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(tripMentionsQueryOptions(client, trip));
  const posts = useMemo(() => data.pages.flatMap((page) => page.mentions), [data]);
  const handleMore = useCallback(async () => {
    try {
      await fetchNextPage();
    } catch (error) {
      console.error('[trip] more mentions', error);
    }
  }, [fetchNextPage]);
  return <SummaryList heading="Mentions of this trip" empty="No mentions yet." posts={posts} hasMore={hasNextPage} loadingMore={isFetchingNextPage} onMore={handleMore} />;
};

export const TripListSkeleton = () => (
  <p className={styles.empty} lang="en">
    Loading…
  </p>
);
