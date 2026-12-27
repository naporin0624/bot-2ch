import { servesWholeBody } from '@bot-2ch/domain/limits';
import type { BranchLinks, Post, PostBody, QuestionLinks } from '@bot-2ch/domain/model';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { PostRecord } from '../../repositories/ports';

export type VisibleState = Extract<PostRecord['state'], { kind: 'visible' }>;

/** The whole text when servesWholeBody allows it, else only the excerpt (design spec §8.1 read_thread). */
export const fitBody = (state: VisibleState, text: string | undefined, maxChars: number): PostBody => {
  const sizes = { chars: state.bodyChars, textChars: state.textChars };
  return text !== undefined && servesWholeBody(state, maxChars) ? { kind: 'full', markdown: text, ...sizes } : { kind: 'truncated', excerpt: state.excerpt, ...sizes };
};

export const linksOf = ({ question, answers, branches }: QuestionLinks & BranchLinks): QuestionLinks & BranchLinks => ({ question, answers, branches });

/** A stored post as the contract's Post; the body is read only for a visible post. */
export const toPost = <E>(record: PostRecord, bodyOf: (state: VisibleState) => ResultAsync<PostBody, E>): ResultAsync<Post, E> => {
  const { state } = record;
  const head = { threadID: record.threadID, no: record.no, createdAt: record.createdAt };
  switch (state.kind) {
    case 'visible':
      return bodyOf(state).map(
        (body): Post => ({
          ...head,
          state: { kind: 'visible', author: state.author, body, attachments: state.attachments, replyTo: state.replyTo, correctedBy: state.correctedBy, ...linksOf(state) },
        }),
      );
    case 'deleted':
      return okAsync({ ...head, state });
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
