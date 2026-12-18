import { Result } from 'neverthrow';

/** A size reader over untrusted bytes, made total: a reader that throws (a bug, a hostile head) gives no size. */
export const measure =
  <Args extends readonly unknown[], Size>(read: (...args: Args) => Size | undefined) =>
  (...args: Args): Size | undefined =>
    Result.fromThrowable(() => read(...args))().unwrapOr(undefined);
