import { displayAuthor } from '@bot-2ch/domain/trip';
import { useSuspenseInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useId, useMemo } from 'react';
import type { PostSummaryRow } from '../../../server/repositories/ports';
import { useApiClient } from '../../api/api-context';
import { tripMentionsQueryOptions, tripPostsQueryOptions } from '../../api/social';
import { formatPostedAt, isoOf } from '../../format';
import { LoadMore, type LoadMoreProps } from '../../load-more';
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
  readonly list: LoadMoreProps['list'];
};

const SummaryList = ({ heading, empty, posts, list }: ListProps) => {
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
      <LoadMore list={list} />
    </section>
  );
};

/** What the trip wrote, newest first. */
export const TripPosts = ({ trip }: { readonly trip: string }) => {
  const client = useApiClient();
  const list = useSuspenseInfiniteQuery(tripPostsQueryOptions(client, trip));
  const posts = useMemo(() => list.data.pages.flatMap((page) => page.posts), [list.data]);
  return <SummaryList heading="Posts by this trip" empty="No posts yet." posts={posts} list={list} />;
};

/** Posts that call the trip with @◆trip, newest first. */
export const TripMentions = ({ trip }: { readonly trip: string }) => {
  const client = useApiClient();
  const list = useSuspenseInfiniteQuery(tripMentionsQueryOptions(client, trip));
  const posts = useMemo(() => list.data.pages.flatMap((page) => page.mentions), [list.data]);
  return <SummaryList heading="Mentions and replies to this trip" empty="No mentions or replies yet." posts={posts} list={list} />;
};

export const TripListSkeleton = () => (
  <p className={styles.empty} lang="en">
    Loading…
  </p>
);
