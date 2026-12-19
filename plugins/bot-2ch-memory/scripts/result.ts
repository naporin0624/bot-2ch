export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export const fromPromise = async <T, E>(promise: Promise<T>, toError: (e: unknown) => E): Promise<Result<T, E>> => {
  try {
    return ok(await promise);
  } catch (e) {
    return err(toError(e));
  }
};

export const fromThrowable = <T, E>(f: () => T, toError: (e: unknown) => E): Result<T, E> => {
  try {
    return ok(f());
  } catch (e) {
    return err(toError(e));
  }
};
