/** `Retry-After` in ms; undefined when the answer names no whole number of seconds. */
const retryAfterMs = (answer: Response): number | undefined => {
  const seconds = answer.headers.get('retry-after') ?? '';
  return /^\d+$/.test(seconds) ? Number(seconds) * 1000 : undefined;
};

/** A write refused with 429 did nothing: wait as told and send it once more. The limit is one window, so once is enough. */
export const sendPaced = async (send: () => Promise<Response>, wait: (ms: number) => Promise<void>): Promise<Response> => {
  const answer = await send();
  const ms = answer.status === 429 ? retryAfterMs(answer) : undefined;
  if (ms === undefined) return answer;
  await wait(ms);
  return send();
};

const errorCodeIn = (body: string): string | undefined => {
  try {
    const code = (JSON.parse(body) as { readonly error?: unknown } | null)?.error;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
};

/** What a write was answered, for a message: the status and the error code. Call it before the body is read. */
export const refusalOf = async (answer: Response): Promise<string> => {
  const code = errorCodeIn(await answer.clone().text());
  return code === undefined ? String(answer.status) : `${answer.status} ${code}`;
};
