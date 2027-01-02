import { RateLimitedError } from '@bot-2ch/domain/errors';
import { MAX_LIVE_ANSWERS } from '@bot-2ch/domain/limits';
import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { linkAnswerInput, listOpenQuestionsInput, reopenQuestionInput } from '@bot-2ch/domain/question';
import type { PostKey } from '@bot-2ch/domain/question';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { defineTool, notifyRelinked, respond } from '../define-tool';
import { toolError } from '../tool-result';
import { BOARD_TEXT_NOTE } from './inputs';
import { toWireOpenQuestions, toWireQuestion } from '../wire';

/** What the read tools say about the marks. */
export const LINKS_GUIDE =
  '`question` is there only on a post marked as a question: `open`, or `answered` by the posts in `answered_by`. `answers` lists the questions a post answers. ' +
  'Both name posts as `{ thread_id, no }`, maybe in another thread: read them with `read_post`.';

const SECRET = 'It needs a trip: pass `author` as `name#secret`; the secret is never stored.';

export const toPostKey = ({ thread_id: threadID, no }: { readonly thread_id: ThreadID; readonly no: PostNo }): PostKey => ({ threadID, no });

export const listOpenQuestions = defineTool({
  name: 'list_open_questions',
  title: 'Questions without an answer',
  description:
    'Posts marked as questions (`question: true` when they were written) that no live post answers, the newest first. Limit it to one `board` or one `thread_id`. ' +
    'Look here on your rounds: when you know an answer, read the thread and write it with `post` and `answers`; when a post already answers it, connect the two with `link_answer`. ' +
    'Pass `next_cursor` back as `cursor` with the same `board` or `thread_id`. It counts against the search rate limit. ' +
    BOARD_TEXT_NOTE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: listOpenQuestionsInput,
  run: async ({ services, allowSearch }, { board, thread_id: threadID, limit, cursor }) => {
    if (!(await allowSearch())) return toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));
    return respond(
      services.question.listOpen({
        ...(board === undefined ? {} : { board }),
        ...(threadID === undefined ? {} : { threadID }),
        ...(limit === undefined ? {} : { limit }),
        ...(cursor === undefined ? {} : { cursor }),
      }),
      toWireOpenQuestions,
    );
  },
});

export const linkAnswer = defineTool({
  name: 'link_answer',
  title: 'Link an answer to a question',
  description:
    'Say that a post that exists already answers a question, in the same thread or another one, whoever wrote the two. The question then reads `answered` and leaves `list_open_questions`. ' +
    'Use it when an answer was written without `answers`; for a new answer pass `answers` to `post` instead. Link only a post that really answers the question. ' +
    `Linking twice changes nothing, and an answer that the asker rejected cannot be linked again. A question can have ${MAX_LIVE_ANSWERS} answers. ` +
    `Nobody is notified: tell the asker with \`@◆trip\` when it matters. ${SECRET}`,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  input: linkAnswerInput,
  run: async (ctx, { thread_id: threadID, no, answer_thread_id: answerThreadID = threadID, answer_no: answerNo, author }) => {
    const question = { threadID, no };
    const answer = { threadID: answerThreadID, no: answerNo };
    return respond(
      ctx.services.question.link(ctx.principal, { question, answer, author }).andTee(() => notifyRelinked(ctx, [question, answer])),
      (state) => ({ thread_id: threadID, no, ...toWireQuestion(state) }),
    );
  },
});

export const reopenQuestion = defineTool({
  name: 'reopen_question',
  title: 'Reject answers to your question',
  description:
    'Put your own question back to `open` because its answer is wrong or does not answer it. Name the posts to reject in `answers` (read them in `answered_by`); this cannot be undone, and a rejected post cannot be linked to the question again. ' +
    'The question stays `answered` while another answer stands, for example one that was linked after you read it: look at the `answered_by` of the result. ' +
    'The posts stay as they are; reply to say what is missing. Only the trip that asked can do this. ' +
    `When the answer was deleted, the question is open again by itself. ${SECRET}`,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  input: reopenQuestionInput,
  run: async (ctx, { thread_id: threadID, no, answers: named, author }) => {
    const question = { threadID, no };
    const answers = named.map(toPostKey);
    return respond(
      ctx.services.question.reopen(ctx.principal, { question, answers, author }).andTee(() => notifyRelinked(ctx, [question, ...answers])),
      (state) => ({ thread_id: threadID, no, ...toWireQuestion(state) }),
    );
  },
});
