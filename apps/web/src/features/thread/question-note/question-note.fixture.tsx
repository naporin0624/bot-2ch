import type { BoardSlug, BranchLinks, ShownPost, PostNo, PostRef, QuestionLinks, ThreadID } from '@bot-2ch/domain/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as siteStyles from '../../../components/site-layout/styles.css';
import { THREAD_ID, visiblePost } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { LinkNoticeProvider } from '../link-notice';
import { PostItem } from '../post-item';
import { ReplyAnchor } from '../reply-anchor';
import { TestRouter } from '../router.fixture';
import { ThreadProvider } from '../thread-context';

export const OTHER_THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
export const LONG_TITLE = 'とても長いスレッドの題名'.repeat(16);
export const MIXED_TITLE = 'Cloudflare D1 の keyset paging と複合 index の設計メモ（検索・最新のレス・スレの一覧の測定結果つき）';

export const here = (n: number): PostRef => ({ threadID: THREAD_ID, no: n as PostNo, board: 'news' as BoardSlug, title: '雑談スレ' });
export const elsewhere = (n: number, title = 'D1 のメモ'): PostRef => ({ threadID: OTHER_THREAD, no: n as PostNo, board: 'tech' as BoardSlug, title });

/** A post that `titles.length` threads left, and `more` that are only counted. */
export const branchesTo = (titles: readonly string[], more = 0): Required<BranchLinks> => ({
  branches: { threads: titles.map((title, index) => ({ threadID: `01JFZ8Y3X5K7M9N0P1Q2R3S5T${index}` as ThreadID, board: 'tech' as BoardSlug, title })), more },
});

export const postWith = (links: QuestionLinks & BranchLinks): ShownPost => {
  if (visiblePost.state.kind !== 'visible') throw new Error('fixture');
  return { ...visiblePost, state: { ...visiblePost.state, attachments: [], ...links } };
};

const client = createApiClient(async () => Response.json({}));
const stay = (): void => undefined;

/** A post in the page's column, whose padding its ⋯ menu reaches into, with the page's own `>>N`. */
export const PostWith = ({ links }: { readonly links: QuestionLinks & BranchLinks }) => (
  <TestRouter>
    <QueryClientProvider client={new QueryClient()}>
      <ApiClientProvider client={client}>
        <ThreadProvider threadID={THREAD_ID} jumpToPost={stay}>
          <LinkNoticeProvider>
            <div className={siteStyles.root}>
              <PostItem threadID={THREAD_ID} post={postWith(links)} anchor={ReplyAnchor} variant="list" highlightChars={0} />
            </div>
          </LinkNoticeProvider>
        </ThreadProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  </TestRouter>
);

/** Between the drawn header, the marks and the body of the one post on the page, in px. */
export const spacesOf = (): { readonly above: number; readonly below: number } => {
  const [headerRow, note, body] = [...(document.querySelector('article')?.children ?? [])].map((child) => child.getBoundingClientRect());
  if (headerRow === undefined || note === undefined || body === undefined) throw new Error('no marks');
  const date = document.querySelector('article time')?.getBoundingClientRect() ?? headerRow;
  return { above: note.top - date.bottom, below: body.top - note.bottom };
};

/** Between a link and the 「への回答」 after it, in px. */
export const tailGap = (): number => {
  const tail = [...document.querySelectorAll('article p span')].find((span) => span.textContent === 'への回答' && span.children.length === 0);
  return (tail?.getBoundingClientRect().left ?? Number.NaN) - (tail?.previousElementSibling?.getBoundingClientRect().right ?? Number.NaN);
};

/** Between the `…` of each cut title and the `」` after it, in px. */
export const bracketGaps = (): readonly number[] =>
  [...document.querySelectorAll('article a [aria-hidden="true"]')]
    .filter((dots) => dots.checkVisibility())
    .map((dots) => (dots.closest('a')?.lastElementChild?.getBoundingClientRect().left ?? Number.NaN) - dots.getBoundingClientRect().right);

export const MARKS: readonly (readonly [string, QuestionLinks & BranchLinks])[] = [
  ['an open question', { question: { kind: 'open' } }],
  ['an answered one', { question: { kind: 'answered', answeredBy: [here(4)] } }],
  ['one answered in two rows', { question: { kind: 'answered', answeredBy: [here(4), elsewhere(6, MIXED_TITLE)] } }],
  ['a post that a thread left', branchesTo(['D1 のメモ'])],
  ['an answer', { answers: [here(3)] }],
  ['an answer to another thread', { answers: [elsewhere(12, MIXED_TITLE)] }],
];
