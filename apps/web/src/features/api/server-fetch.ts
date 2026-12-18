import type { ApiFetch } from './client';

// SSR reaches the API in process: a Worker cannot fetch its own route, and the page request already passed
// accessAuth. server.ts builds this per request and hands it to Start as request context (`apiFetch`).

/** Headers the API reads from the page request: accessAuth's, and the client IP the search limit counts (the edge sets it). */
const FORWARDED_HEADERS = ['cookie', 'cf-access-jwt-assertion', 'cf-connecting-ip'] as const;

const urlOf = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));

/** An ApiFetch that sends `/api/...` to `dispatch` (the Hono app) with the page request's auth headers. */
export const createInProcessApiFetch =
  (page: Request, dispatch: (request: Request) => Response | Promise<Response>): ApiFetch =>
  async (input, init) => {
    const headers = new Headers(init?.headers);
    for (const name of FORWARDED_HEADERS) {
      const value = page.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return dispatch(new Request(new URL(urlOf(input), page.url), { ...init, headers }));
  };

export class MissingApiFetchError extends Error {
  override readonly name = 'MissingApiFetchError';

  constructor() {
    super('SSR has no apiFetch in the Start request context; pass it from server.ts (handler.fetch(request, { context: { apiFetch } }))');
  }
}

/** The `apiFetch` server.ts put in the Start request context. */
export const apiFetchFromContext = (context: unknown): ApiFetch => {
  const candidate: unknown = typeof context === 'object' && context !== null && 'apiFetch' in context ? context.apiFetch : undefined;
  if (typeof candidate !== 'function') throw new MissingApiFetchError();
  return candidate as ApiFetch;
};
