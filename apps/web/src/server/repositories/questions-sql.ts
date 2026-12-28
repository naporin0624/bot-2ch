import { MAX_ANSWERED_QUESTIONS, MAX_LIVE_ANSWERS } from '@bot-2ch/domain/limits';
import type { BoardSlug, EpochMillis, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import { MAX_OUTLINE_QUESTIONS } from '@bot-2ch/domain/thread-outline';
import { allOf, fragment } from './sql';
import type { Fragment } from './sql';

// Questions and answers (specs/post-questions.qnt). Every condition of a write is inside its one statement, and every
// read asks for a live answer with the same JOINS and LIVE.

/** Who links an answer, and when. */
export type AnswerWriter = { readonly trip: Trip; readonly principal: string; readonly now: EpochMillis };
export type OpenQuestionFilter = { readonly board?: BoardSlug; readonly threadID?: ThreadID };
/** `exceptTrip`: leave out the questions this trip asked. */
export type OpenQuestionCountFilter = { readonly board?: BoardSlug; readonly excludeBoards?: readonly BoardSlug[]; readonly exceptTrip?: Trip };

/** Distinct posts as the JSON the statements read with json_each. */
export const keysJSON = (posts: readonly PostKey[]): string => JSON.stringify(posts.map(({ threadID, no }) => [threadID, no]));

/** The post of a row as p, with its thread t and board b. CROSS JOIN keeps the lookups on the primary keys, in this order. */
export const postOf = (threadID: string, no: string): string =>
  `CROSS JOIN posts p ON p.thread_id = ${threadID} AND p.no = ${no} CROSS JOIN threads t ON t.id = p.thread_id CROSS JOIN boards b ON b.slug = t.board_slug`;
export const LIVE = 'p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL';

/** Whether the post is a question that can still be read. */
export const liveQuestionSQL = (threadID: string, no: string): string =>
  `SELECT q.no FROM post_questions q ${postOf('q.thread_id', 'q.no')} WHERE q.thread_id = ${threadID} AND q.no = ${no} AND ${LIVE}`;

/** The live answers of a question; the arguments must not name p, t, b or a. */
const liveAnswers = (threadID: string, no: string): string =>
  `FROM post_answers a ${postOf('a.answer_thread_id', 'a.answer_no')} WHERE a.question_thread_id = ${threadID} AND a.question_no = ${no} AND a.rejected_at IS NULL AND ${LIVE}`;

/** liveQuestionSQL for a question that can take one more answer. */
export const answerableQuestionSQL = (threadID: string, no: string): string => `${liveQuestionSQL(threadID, no)} AND (SELECT COUNT(*) ${liveAnswers('q.thread_id', 'q.no')}) < ${MAX_LIVE_ANSWERS}`;

/** How many questions a post was linked to; a rejected or dead link counts, because a read of the post looks at it too. */
const answerOf = (threadID: string, no: string): string => `(SELECT COUNT(*) FROM post_answers a WHERE a.answer_thread_id = ${threadID} AND a.answer_no = ${no})`;

export const linkAnswerSQL = (question: PostKey, answer: PostKey, { trip, principal, now }: AnswerWriter): Fragment =>
  fragment(
    `INSERT INTO post_answers (question_thread_id, question_no, answer_thread_id, answer_no, linked_by_trip, linked_by_principal, linked_at)
  SELECT ?1, ?2, p.thread_id, p.no, ?5, ?6, ?7 FROM (SELECT 1) one ${postOf('?3', '?4')}
  WHERE ${LIVE} AND (?1, ?2) <> (?3, ?4) AND ${answerOf('?3', '?4')} < ${MAX_ANSWERED_QUESTIONS} AND EXISTS (${answerableQuestionSQL('?1', '?2')})
  ON CONFLICT DO NOTHING RETURNING answer_no`,
    question.threadID,
    question.no,
    answer.threadID,
    answer.no,
    trip,
    principal,
    now,
  );

/** All of the named answers or none: a name that is not linked rejects nothing. */
export const rejectAnswersSQL = (question: PostKey, answers: readonly PostKey[], trip: Trip, now: EpochMillis): Fragment => {
  const named = '(answer_thread_id, answer_no) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?3))';
  return fragment(
    `UPDATE post_answers SET rejected_at = ?5
  WHERE question_thread_id = ?1 AND question_no = ?2 AND rejected_at IS NULL AND ${named}
    AND EXISTS (${liveQuestionSQL('?1', '?2')} AND p.author_trip = ?4)
    AND json_array_length(?3) = (SELECT COUNT(*) FROM post_answers WHERE question_thread_id = ?1 AND question_no = ?2 AND ${named})
  RETURNING answer_no`,
    question.threadID,
    question.no,
    keysJSON(answers),
    trip,
    now,
  );
};

export const postFactsSQL = (posts: readonly PostKey[]): Fragment =>
  fragment(
    `SELECT p.thread_id, p.no, p.author_trip, q.no IS NOT NULL AS question, ${LIVE} AS live, (SELECT COUNT(*) ${liveAnswers('q.thread_id', 'q.no')}) AS answers, ${answerOf('p.thread_id', 'p.no')} AS answer_of
  FROM json_each(?1) k ${postOf('k.value ->> 0', 'k.value ->> 1')} LEFT JOIN post_questions q ON q.thread_id = p.thread_id AND q.no = p.no ORDER BY k.key`,
    keysJSON(posts),
  );

/** The live questions of a thread; the newest, which an outline shows, with their live answers as JSON `[thread_id, no]`. */
export const threadQuestionsSQL = (threadID: ThreadID): Fragment =>
  fragment(
    `SELECT q.no, CASE WHEN ROW_NUMBER() OVER (ORDER BY q.no DESC) <= ${MAX_OUTLINE_QUESTIONS} THEN (SELECT json_group_array(json_array(p.thread_id, p.no)) ${liveAnswers('q.thread_id', 'q.no')}) ELSE '[]' END AS answers
  FROM post_questions q CROSS JOIN posts asked ON asked.thread_id = q.thread_id AND asked.no = q.no WHERE q.thread_id = ? AND asked.deleted_at IS NULL ORDER BY q.no`,
    threadID,
  );

export const answerLinksSQL = (question: PostKey): Fragment =>
  fragment(
    'SELECT answer_thread_id, answer_no, rejected_at IS NOT NULL AS rejected FROM post_answers WHERE question_thread_id = ?1 AND question_no = ?2 ORDER BY answer_thread_id, answer_no',
    question.threadID,
    question.no,
  );

type Side = 'question' | 'answer';

/** The links of the given posts from one side, each with the live post on the other side. */
const linksFrom = (kind: 'answered_by' | 'answers', side: Side, other: Side): string =>
  `SELECT '${kind}' AS kind, a.${side}_thread_id AS thread_id, a.${side}_no AS no, p.thread_id AS ref_thread_id, p.no AS ref_no, t.board_slug AS ref_board, t.title AS ref_title, a.linked_at AS linked_at
  FROM json_each(?1) k CROSS JOIN post_answers a ON a.${side}_thread_id = k.value ->> 0 AND a.${side}_no = k.value ->> 1 ${postOf(`a.${other}_thread_id`, `a.${other}_no`)}
  WHERE a.rejected_at IS NULL AND ${LIVE}`;

/** For each given post: whether it is a question, the answers it has and the questions it answers. */
export const questionLinksSQL = (posts: readonly PostKey[]): Fragment =>
  fragment(
    `SELECT 'question' AS kind, q.thread_id AS thread_id, q.no AS no, NULL AS ref_thread_id, NULL AS ref_no, NULL AS ref_board, NULL AS ref_title, 0 AS linked_at
  FROM json_each(?1) k CROSS JOIN post_questions q ON q.thread_id = k.value ->> 0 AND q.no = k.value ->> 1
  UNION ALL ${linksFrom('answered_by', 'question', 'answer')}
  UNION ALL ${linksFrom('answers', 'answer', 'question')}
  ORDER BY linked_at, ref_thread_id, ref_no`,
    keysJSON(posts),
  );

/** The newest first; the seq of post_questions is the keyset, so an answered question costs a lookup and no sort. */
export const openQuestionsSQL = ({ board, threadID }: OpenQuestionFilter, before: number | undefined, limit: number): Fragment => {
  const where = allOf([
    before === undefined ? undefined : fragment('q.seq < ?', before),
    threadID === undefined ? undefined : fragment('q.thread_id = ?', threadID),
    board === undefined ? undefined : fragment('t.board_slug = ?', board),
    fragment(LIVE),
    fragment(`NOT EXISTS (SELECT 1 ${liveAnswers('q.thread_id', 'q.no')})`),
  ]);
  return fragment(
    `SELECT q.seq, p.thread_id, t.board_slug, t.title, p.no, p.author_name, p.author_trip, p.excerpt, p.created_at
  FROM post_questions q ${postOf('q.thread_id', 'q.no')} WHERE ${where.sql} ORDER BY q.seq DESC LIMIT ?`,
    ...where.binds,
    limit,
  );
};

/** How many of the `newest` questions are open. The bound comes before the filters, so answered ones cannot make it walk further. */
export const countOpenQuestionsSQL = ({ board, excludeBoards, exceptTrip }: OpenQuestionCountFilter, newest: number): Fragment => {
  const where = allOf([
    board === undefined ? undefined : fragment('t.board_slug = ?', board),
    excludeBoards === undefined ? undefined : fragment('t.board_slug NOT IN (SELECT value FROM json_each(?))', JSON.stringify(excludeBoards)),
    exceptTrip === undefined ? undefined : fragment('p.author_trip IS NOT ?', exceptTrip),
    fragment(LIVE),
    fragment(`NOT EXISTS (SELECT 1 ${liveAnswers('q.thread_id', 'q.no')})`),
  ]);
  return fragment(`SELECT COUNT(*) AS open FROM (SELECT thread_id, no FROM post_questions ORDER BY seq DESC LIMIT ?) q ${postOf('q.thread_id', 'q.no')} WHERE ${where.sql}`, newest, ...where.binds);
};
