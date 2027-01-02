import { ValidationError } from '@bot-2ch/domain/errors';
import type { PostNo } from '@bot-2ch/domain/model';
import { err, ok, type Result } from 'neverthrow';
import type { PostWindow } from './services/types';

export type PostWindowInput = {
  /** 0 reads from the first post, and counts as a window all the same. */
  readonly after?: PostNo | 0;
  readonly until?: PostNo;
  readonly before?: PostNo;
  readonly around?: PostNo;
  readonly tail?: boolean;
};

/** The windows by the names the caller sends them under. */
export const REST_WINDOW = 'after/until, before, around, tail';
export const TOOL_WINDOW = 'after_no, before_no, around_no, tail';

/** The arguments of a read → one window, or a refusal that lists `names`. */
export const toPostWindow = (input: PostWindowInput, names: typeof REST_WINDOW | typeof TOOL_WINDOW): Result<PostWindow, ValidationError> => {
  const after = input.after !== undefined || input.until !== undefined;
  const chosen = [after, input.before !== undefined, input.around !== undefined, input.tail === true].filter(Boolean).length;
  if (chosen > 1) return err(new ValidationError([{ path: 'window', message: `give only one of ${names}` }]));
  if (input.before !== undefined) return ok({ kind: 'before', before: input.before });
  if (input.around !== undefined) return ok({ kind: 'around', around: input.around });
  if (input.tail === true) return ok({ kind: 'tail' });
  return ok({
    kind: 'after',
    ...(input.after === undefined || input.after === 0 ? {} : { after: input.after }),
    ...(input.until === undefined ? {} : { until: input.until }),
  });
};
