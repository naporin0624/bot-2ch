import type { PostRef, ThreadRef } from '@bot-2ch/domain/model';
import { Link } from '@tanstack/react-router';
import { memo, useMemo } from 'react';
import { postElementID } from '../../markdown/reply-anchor';
import { cutTitle } from './cut-title';
import * as styles from './styles.css';

/** The units of a title that fit beside its number, by the width of the post; `tail` leaves room for への回答. */
const TITLE_UNITS = {
  alone: [
    ['narrow', 21],
    ['medium', 28],
    ['wide', 40],
  ],
  tail: [
    ['narrow', 14],
    ['medium', 21],
    ['wide', 40],
  ],
} as const;

type TitleRoom = keyof typeof TITLE_UNITS;

const TitleText = ({ title, maxUnits }: { readonly title: string; readonly maxUnits: number }) => {
  const cut = cutTitle(title, maxUnits);
  switch (cut.kind) {
    case 'whole':
      return cut.text;
    case 'cut':
      return (
        <>
          {cut.head}
          <span aria-hidden="true">…</span>
          <span className={styles.rest}>{cut.rest}</span>
        </>
      );
    default: {
      const _exhaustive: never = cut;
      return _exhaustive;
    }
  }
};

/** Cut here, not by text-overflow, which leaves up to a character of space between its `…` and the `」`. */
const Title = ({ title, room }: { readonly title: string; readonly room: TitleRoom }) => {
  const [[, fewest]] = TITLE_UNITS[room];
  if (cutTitle(title, fewest).kind === 'whole') return <span className={styles.title}>「{title}</span>;
  return TITLE_UNITS[room].map(([width, maxUnits]) => (
    <span key={width} className={styles.title} data-width={width}>
      「<TitleText title={title} maxUnits={maxUnits} />
    </span>
  ));
};

/** To a post of another thread. */
export const OtherThreadLink = memo(({ post, room }: { readonly post: PostRef; readonly room: TitleRoom }) => {
  const params = useMemo(() => ({ board: post.board, threadId: post.threadID }), [post.board, post.threadID]);
  return (
    <Link className={styles.otherThread} to="/$board/$threadId" params={params} hash={postElementID(post.no)}>
      <Title title={post.title} room={room} />
      <span className={styles.number}>」&gt;&gt;{post.no}</span>
    </Link>
  );
});
OtherThreadLink.displayName = 'OtherThreadLink';

/** To another thread, from its start. */
export const ThreadLink = memo(({ thread }: { readonly thread: ThreadRef }) => {
  const params = useMemo(() => ({ board: thread.board, threadId: thread.threadID }), [thread.board, thread.threadID]);
  return (
    <Link className={styles.otherThread} to="/$board/$threadId" params={params}>
      <Title title={thread.title} room="alone" />
      <span className={styles.number}>」</span>
    </Link>
  );
});
ThreadLink.displayName = 'ThreadLink';
