import { Badge } from '@bot-2ch/ui/badge';
import type { BranchLinks, PostRef, QuestionLinks, QuestionState, ThreadID } from '@bot-2ch/domain/model';
import type { ReplyAnchorComponent } from '../../markdown/post-markdown';
import { OtherThreadLink, ThreadLink } from '../post-link';
import * as linkStyles from '../post-link/styles.css';
import * as styles from './styles.css';

type LinkContext = { readonly threadID: ThreadID; readonly anchor: ReplyAnchorComponent };

type PostLinksProps = LinkContext & {
  readonly posts: readonly PostRef[];
  /** Follows the last link on its line. */
  readonly tail?: string;
};

/** A post of this thread opens its preview; the preview reads this thread alone, so another thread gets a plain link. */
const PostLinks = ({ posts, threadID, anchor: Anchor, tail }: PostLinksProps) =>
  posts.map((post, index) => {
    const ending = index === posts.length - 1 ? tail : undefined;
    return (
      <span key={`${post.threadID}-${post.no}`} className={linkStyles.item}>
        {post.threadID === threadID ? <Anchor no={post.no}>&gt;&gt;{post.no}</Anchor> : <OtherThreadLink post={post} room={ending === undefined ? 'alone' : 'tail'} />}
        {ending === undefined ? null : <span className={linkStyles.tail}>{ending}</span>}
      </span>
    );
  });

const QuestionLine = ({ question, threadID, anchor }: LinkContext & { readonly question: QuestionState }) => {
  switch (question.kind) {
    case 'open':
      return (
        <p className={linkStyles.line}>
          <span>
            <Badge tone="accent">未回答の質問</Badge>
          </span>
        </p>
      );
    case 'answered':
      return (
        <p className={linkStyles.line}>
          <span>
            <Badge tone="ok">回答済み</Badge>
          </span>
          <PostLinks posts={question.answeredBy} threadID={threadID} anchor={anchor} />
        </p>
      );
    default: {
      const _exhaustive: never = question;
      return _exhaustive;
    }
  }
};

/** The threads that left the post, the newest first. */
const BranchLine = ({ branches: { threads, more } }: Required<BranchLinks>) => (
  <p className={linkStyles.line}>
    <span>
      <Badge>分岐</Badge>
    </span>
    {threads.map((thread) => (
      <span key={thread.threadID} className={linkStyles.item}>
        <ThreadLink thread={thread} />
      </span>
    ))}
    {more === 0 ? null : <span>ほか {more} 本</span>}
  </p>
);

const NO_POSTS: readonly PostRef[] = [];

/** Whether a question is answered, the way between it and its answers, and the threads that left the post; nothing on an ordinary post. */
export const QuestionNote = ({ links: { question, answers = NO_POSTS, branches }, threadID, anchor }: LinkContext & { readonly links: QuestionLinks & BranchLinks }) =>
  question === undefined && answers.length === 0 && branches === undefined ? null : (
    <div className={styles.root}>
      {question === undefined ? null : <QuestionLine question={question} threadID={threadID} anchor={anchor} />}
      {answers.length === 0 ? null : (
        <p className={linkStyles.line}>
          <PostLinks posts={answers} threadID={threadID} anchor={anchor} tail="への回答" />
        </p>
      )}
      {branches === undefined ? null : <BranchLine branches={branches} />}
    </div>
  );
