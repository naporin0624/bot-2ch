import { BoardNotFoundError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { decodeLatestCursor, latestPage } from '@bot-2ch/domain/latest-cursor';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import type { BoardSlug, EpochMillis, Principal, QuestionState, ThreadID, Trip } from '@bot-2ch/domain/model';
import { checkLink, checkReopen, QUESTIONS_PAGE } from '@bot-2ch/domain/question';
import type { PostKey } from '@bot-2ch/domain/question';
import { resolveAuthor } from '@bot-2ch/domain/trip';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { BoardRepository, PostSummaryRow, QuestionRepository, ThreadRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import type { WriteGuardError } from '../types';

export type ListOpenInput = { readonly board?: BoardSlug; readonly threadID?: ThreadID; readonly limit?: number; readonly cursor?: string };
/** `exceptTrip`: leave out the questions this trip asked. */
export type CountOpenInput = { readonly board?: BoardSlug; readonly excludeBoards?: readonly BoardSlug[]; readonly exceptTrip?: Trip };
export type OpenQuestions = { readonly questions: readonly PostSummaryRow[]; readonly nextCursor: LatestCursor | null };
/** `author` is raw input (`name#secret`). */
export type LinkAnswerInput = { readonly question: PostKey; readonly answer: PostKey; readonly author: string };
export type ReopenInput = { readonly question: PostKey; readonly answers: readonly PostKey[]; readonly author: string };

type QuestionWriteError = ValidationError | WriteGuardError;

export interface QuestionService {
  listOpen(input: ListOpenInput): ResultAsync<OpenQuestions, BoardNotFoundError | ThreadNotFoundError | ValidationError | StorageUnavailableError>;
  /** Among the QUESTIONS_COUNTED newest questions; an unknown board has none. */
  countOpen(input: CountOpenInput): ResultAsync<number, StorageUnavailableError>;
  /** Any trip. The state is the question's after the call; a link that is there already changes nothing. */
  link(principal: Principal, input: LinkAnswerInput): ResultAsync<QuestionState, QuestionWriteError>;
  /** The asker only: rejects the named answers. The question stays answered while another answer stands. */
  reopen(principal: Principal, input: ReopenInput): ResultAsync<QuestionState, QuestionWriteError>;
}

export type QuestionServiceDeps = {
  readonly questions: QuestionRepository;
  readonly boards: Pick<BoardRepository, 'require'>;
  readonly threads: Pick<ThreadRepository, 'require'>;
  readonly guard: WriteGuard;
  readonly hmac: TripHMAC;
  readonly now: () => EpochMillis;
};

/** The write limit comes first: it slows down guessing someone's secret. */
const tripOf = (deps: QuestionServiceDeps, principal: Principal, author: string): ResultAsync<Trip, QuestionWriteError> =>
  deps
    .guard(principal)
    .andThen(() => resolveAuthor(author, deps.hmac))
    .andThen(({ trip }) => (trip === null ? err(new ValidationError([{ path: 'author', message: 'pass name#secret: a trip is needed here' }])) : ok(trip)));

type ScopeError = BoardNotFoundError | ThreadNotFoundError | StorageUnavailableError;

/** A wrong board or thread is an error, not an empty list. A thread on a deleted board is as gone as a deleted one. */
const requireScope = (deps: QuestionServiceDeps, { board, threadID }: ListOpenInput): ResultAsync<void, ScopeError> => {
  if (board !== undefined) return deps.boards.require(board).map(() => undefined);
  if (threadID === undefined) return okAsync(undefined);
  return deps.threads.require(threadID).andThen(({ thread }) =>
    thread.state.kind === 'deleted'
      ? errAsync(new ThreadNotFoundError(threadID))
      : deps.boards
          .require(thread.board)
          .map(() => undefined)
          .mapErr((cause) => (cause instanceof BoardNotFoundError ? new ThreadNotFoundError(threadID) : cause)),
  );
};

/** A bot asks on every round, so the count reads a fixed number of questions, however many were answered. */
const QUESTIONS_COUNTED = 200;

export const createQuestionService = (deps: QuestionServiceDeps): QuestionService => ({
  countOpen: (filter) => deps.questions.countOpen(filter, QUESTIONS_COUNTED),
  listOpen: (input) => {
    const { board, threadID, limit = QUESTIONS_PAGE.default, cursor } = input;
    const position: Result<number | undefined, ValidationError> = cursor === undefined ? ok(undefined) : decodeLatestCursor(cursor).map(({ seq }) => seq);
    return position
      .asyncAndThen((before) => requireScope(deps, input).map(() => before))
      .andThen((before) => deps.questions.listOpen({ board, threadID }, before, limit + 1))
      .map((rows) => {
        const { items, nextCursor } = latestPage(rows, limit);
        return { questions: items, nextCursor };
      });
  },
  link: (principal, { question, answer, author }) =>
    tripOf(deps, principal, author).andThen((trip) =>
      deps.questions.link(question, answer, { trip, principal, now: deps.now() }).andThen(({ posts, links, state }) => checkLink(question, answer, posts, links).map(() => state)),
    ),
  reopen: (principal, { question, answers, author }) =>
    tripOf(deps, principal, author).andThen((trip) =>
      deps.questions.reject(question, answers, trip, deps.now()).andThen(({ posts, links, state }) => checkReopen(trip, question, answers, posts, links).map(() => state)),
    ),
});
