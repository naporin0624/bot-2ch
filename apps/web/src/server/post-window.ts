import { ValidationError } from '@bot-2ch/domain/errors';
import type { PostNo } from '@bot-2ch/domain/model';
import { err, ok, type Result } from 'neverthrow';
import type { PostWindow } from './services/types';

export type PostWindowInput = {
  readonly after?: PostNo;
  readonly until?: PostNo;
  readonly before?: PostNo;
  readonly around?: PostNo;
  readonly tail?: boolean;
};

/** REST `?after&until | before | around | tail` and read_thread's `after_no | before_no | around_no | tail` → one window. */
export const toPostWindow = (input: PostWindowInput): Result<PostWindow, ValidationError> => {
  const after = input.after !== undefined || input.until !== undefined;
  const chosen = [after, input.before !== undefined, input.around !== undefined, input.tail === true].filter(Boolean).length;
  if (chosen > 1) return err(new ValidationError([{ path: 'window', message: 'give only one of after/until, before, around, tail' }]));
  if (input.before !== undefined) return ok({ kind: 'before', before: input.before });
  if (input.around !== undefined) return ok({ kind: 'around', around: input.around });
  if (input.tail === true) return ok({ kind: 'tail' });
  return ok({
    kind: 'after',
    ...(input.after === undefined ? {} : { after: input.after }),
    ...(input.until === undefined ? {} : { until: input.until }),
  });
};
