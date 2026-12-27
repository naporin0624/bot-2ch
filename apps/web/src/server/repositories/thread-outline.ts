import type { PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { correctedByIn, correctionsStatement } from './corrections';
import { fromStorage, prepare } from './d1';
import type { DB } from './d1';
import { threadQuestionsSQL } from './questions-sql';
import type { Fragment } from './sql';
import type { ThreadOutlineRepository } from './thread-digest-port';
import { postStartsSQL, threadCorrectionsSQL, threadRepliedSQL } from './thread-outline-sql';

type QuestionRow = { readonly no: PostNo; readonly answers: string };
type CorrectionRow = { readonly to_no: PostNo; readonly from_no: PostNo };
type RepliedRow = { readonly to_no: PostNo; readonly replies: number };
type StartRow = { readonly no: PostNo; readonly author_name: string; readonly author_trip: Trip | null; readonly created_at: number; readonly excerpt: string };

const rowsIn = <Row>(result: D1Result | undefined): readonly Row[] => (result?.results ?? []) as readonly Row[];

const toAnswers = (json: string) => (JSON.parse(json) as readonly (readonly [ThreadID, PostNo])[]).map(([threadID, no]) => ({ threadID, no }));

export const createThreadOutlineRepository = (db: DB): ThreadOutlineRepository => {
  const d1 = db.$client;
  const statement = ({ sql, binds }: Fragment): D1PreparedStatement => prepare(d1, sql, binds);
  return {
    linksOf: (threadID) =>
      fromStorage(d1.batch([threadQuestionsSQL(threadID), threadCorrectionsSQL(threadID), threadRepliedSQL(threadID)].map(statement))).map(([questions, corrections, replied]) => ({
        questions: rowsIn<QuestionRow>(questions).map(({ no, answers }) => ({ no, answeredBy: toAnswers(answers) })),
        corrections: rowsIn<CorrectionRow>(corrections).map((row) => ({ no: row.to_no, by: row.from_no })),
        replied: rowsIn<RepliedRow>(replied).map((row) => ({ no: row.to_no, replies: row.replies })),
      })),
    startsOf: (threadID, nos, chars) =>
      fromStorage(statement(postStartsSQL(threadID, nos, chars)).all<StartRow>()).map(({ results }) =>
        results.map((row) => ({ no: row.no, author: { name: row.author_name, trip: row.author_trip }, createdAt: row.created_at, excerpt: row.excerpt })),
      ),
    startOf: (threadID, no, chars) =>
      fromStorage(d1.batch([statement(postStartsSQL(threadID, [no], chars)), correctionsStatement(d1, [{ threadID, no }])])).map(([starts, corrections]) =>
        rowsIn<StartRow>(starts)
          .map(({ excerpt }) => ({ excerpt, correctedBy: correctedByIn(corrections)({ threadID, no }) }))
          .at(0),
      ),
  };
};
