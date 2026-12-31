export type ToolAnswer = { readonly isError: boolean; readonly payload: Readonly<Record<string, unknown>> };

/** How long a refused call asks to wait; undefined when it was not the write limit, or names no time. */
const retryAfterMs = ({ isError, payload }: ToolAnswer): number | undefined => {
  const ms = payload['retry_after_ms'];
  return isError && payload['code'] === 'RATE_LIMITED' && Number.isFinite(ms) ? Number(ms) : undefined;
};

/** A write refused with RATE_LIMITED did nothing: wait as told and send it once more, as `sendPaced` does for REST. */
export const callPaced = async (call: () => Promise<ToolAnswer>, wait: (ms: number) => Promise<void>): Promise<ToolAnswer> => {
  const answer = await call();
  const ms = retryAfterMs(answer);
  if (ms === undefined) return answer;
  await wait(ms);
  return call();
};

/** The error code of an answer, for a message: of the call, or of the push inside a post that was written. */
export const answeredCode = ({ isError, payload }: ToolAnswer): string => {
  const { notification } = payload as { readonly notification?: { readonly error?: { readonly code?: unknown } } | null };
  const code = isError ? payload['code'] : notification?.error?.code;
  if (typeof code === 'string') return code;
  return isError ? 'an error without a code' : 'no error';
};
