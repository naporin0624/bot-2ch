import type { BoardSlug, PostNo, PostRef, QuestionLinks, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { AnswerLink, PostFact, PostKey } from '@bot-2ch/domain/question';
import type { DB } from './d1';
import { fromStorage, prepare } from './d1';
import { toPostSummary } from './latest';
import type { PostSummaryDBRow } from './latest';
import type { QuestionFacts, QuestionRepository } from './ports';
import { answerLinksSQL, countOpenQuestionsSQL, linkAnswerSQL, openQuestionsSQL, postFactsSQL, questionLinksSQL, rejectAnswersSQL } from './questions-sql';
import type { Fragment } from './sql';

type LinkRow = { readonly thread_id: string; readonly no: number } & (
  | { readonly kind: 'question' }
  | { readonly kind: 'answered_by' | 'answers'; readonly ref_thread_id: string; readonly ref_no: number; readonly ref_board: string; readonly ref_title: string }
);
type FactRow = {
  readonly thread_id: string;
  readonly no: number;
  readonly author_trip: string | null;
  readonly question: number;
  readonly live: number;
  readonly answers: number;
  readonly answer_of: number;
};
type AnswerRow = { readonly answer_thread_id: string; readonly answer_no: number; readonly rejected: number };

const statementOf = (d1: D1Database, { sql, binds }: Fragment): D1PreparedStatement => prepare(d1, sql, binds);

export const questionLinksStatement = (d1: D1Database, posts: readonly PostKey[]): D1PreparedStatement => statementOf(d1, questionLinksSQL(posts));

/** Reads what questionLinksStatement returned: the marks and links of the given post, none for an ordinary one. */
export const questionLinksIn =
  (result: D1Result | undefined) =>
  ({ threadID, no }: PostKey): QuestionLinks => {
    const rows = ((result?.results ?? []) as readonly LinkRow[]).filter((row) => row.thread_id === threadID && row.no === no);
    const refsOf = (kind: 'answered_by' | 'answers'): readonly PostRef[] =>
      rows.flatMap((row) => (row.kind === kind ? [{ threadID: row.ref_thread_id as ThreadID, no: row.ref_no as PostNo, board: row.ref_board as BoardSlug, title: row.ref_title }] : []));
    const answeredBy = refsOf('answered_by');
    const answers = refsOf('answers');
    return {
      ...(rows.some((row) => row.kind === 'question') ? { question: answeredBy.length === 0 ? { kind: 'open' } : { kind: 'answered', answeredBy } } : {}),
      ...(answers.length === 0 ? {} : { answers }),
    };
  };

export const postFactsStatement = (d1: D1Database, posts: readonly PostKey[]): D1PreparedStatement => statementOf(d1, postFactsSQL(posts));

export const postFactsIn = (result: D1Result | undefined): readonly PostFact[] =>
  ((result?.results ?? []) as readonly FactRow[]).map((row) => ({
    threadID: row.thread_id as ThreadID,
    no: row.no as PostNo,
    trip: row.author_trip as Trip | null,
    question: row.question === 1,
    live: row.live === 1,
    answers: row.answers,
    answerOf: row.answer_of,
  }));

const answerLinksIn = (result: D1Result | undefined): readonly AnswerLink[] =>
  ((result?.results ?? []) as readonly AnswerRow[]).map((row) => ({ threadID: row.answer_thread_id as ThreadID, no: row.answer_no as PostNo, rejected: row.rejected === 1 }));

export const createQuestionRepository = (db: DB): QuestionRepository => {
  const d1 = db.$client;
  /** One batch is one transaction: the facts are those the write was decided on, so they explain why it wrote nothing. */
  const write = (statement: Fragment, question: PostKey, posts: readonly PostKey[]) =>
    fromStorage(d1.batch([statementOf(d1, statement), postFactsStatement(d1, posts), statementOf(d1, answerLinksSQL(question)), questionLinksStatement(d1, [question])])).map(
      ([, facts, links, state]): QuestionFacts => ({ posts: postFactsIn(facts), links: answerLinksIn(links), state: questionLinksIn(state)(question).question ?? { kind: 'open' } }),
    );
  return {
    listOpen: (filter, before, limit) => fromStorage(statementOf(d1, openQuestionsSQL(filter, before, limit)).all<PostSummaryDBRow>()).map(({ results }) => results.map(toPostSummary)),
    countOpen: (filter, newest) => fromStorage(statementOf(d1, countOpenQuestionsSQL(filter, newest)).first<number>('open')).map((open) => open ?? 0),
    link: (question, answer, writer) => write(linkAnswerSQL(question, answer, writer), question, [question, answer]),
    reject: (question, answers, trip, now) => write(rejectAnswersSQL(question, answers, trip, now), question, [question]),
  };
};
