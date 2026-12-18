// Mirrors specs/url-fetch.qnt. One upload_attachment({ url }) fetch: every URL is checked by the SSRF guard
// before it is requested, redirects go back through the check, and the chain stops after MAX_REDIRECTS.

export const MAX_REDIRECTS = 3;

/** What a request answered, as the driver reports it. */
export type FetchResponse =
  | { readonly kind: 'ok'; readonly length: number | undefined; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: 'redirect'; readonly location: string }
  | { readonly kind: 'error' };

export type FetchFailure =
  | { readonly kind: 'unsafe' }
  | { readonly kind: 'unresolved' }
  | { readonly kind: 'tooManyRedirects' }
  | { readonly kind: 'tooLarge'; readonly bytes: number }
  | { readonly kind: 'error' };

export type UrlFetch =
  | { readonly kind: 'checking'; readonly url: URL; readonly redirects: number }
  | { readonly kind: 'fetching'; readonly url: URL; readonly redirects: number }
  | { readonly kind: 'fetched'; readonly length: number | undefined; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: 'failed'; readonly failure: FetchFailure };

/** The guard's answer: public only, refused (URL rules or a private address), or a name with no DNS answer. */
export type CheckVerdict = 'safe' | 'unsafe' | 'unresolved';

export type UrlFetchEvent = { readonly kind: 'checked'; readonly verdict: CheckVerdict } | { readonly kind: 'responded'; readonly response: FetchResponse };

export type UrlFetchEffect = { readonly kind: 'check'; readonly url: URL } | { readonly kind: 'request'; readonly url: URL };

export const start = (url: URL): UrlFetch => ({ kind: 'checking', url, redirects: 0 });

const resolveLocation = (location: string, base: URL): URL | undefined => (URL.canParse(location, base) ? new URL(location, base) : undefined);

const onResponse = (state: Extract<UrlFetch, { kind: 'fetching' }>, response: FetchResponse, maxBytes: number): UrlFetch => {
  switch (response.kind) {
    case 'ok':
      return response.length !== undefined && response.length > maxBytes
        ? { kind: 'failed', failure: { kind: 'tooLarge', bytes: response.length } }
        : { kind: 'fetched', length: response.length, body: response.body };
    case 'redirect': {
      if (state.redirects >= MAX_REDIRECTS) return { kind: 'failed', failure: { kind: 'tooManyRedirects' } };
      const next = resolveLocation(response.location, state.url);
      return next === undefined ? { kind: 'failed', failure: { kind: 'error' } } : { kind: 'checking', url: next, redirects: state.redirects + 1 };
    }
    case 'error':
      return { kind: 'failed', failure: { kind: 'error' } };
    default: {
      const _exhaustive: never = response;
      return _exhaustive;
    }
  }
};

const onChecked = (state: Extract<UrlFetch, { kind: 'checking' }>, verdict: CheckVerdict): UrlFetch => {
  switch (verdict) {
    case 'safe':
      return { kind: 'fetching', url: state.url, redirects: state.redirects };
    case 'unsafe':
      return { kind: 'failed', failure: { kind: 'unsafe' } };
    case 'unresolved':
      return { kind: 'failed', failure: { kind: 'unresolved' } };
    default: {
      const _exhaustive: never = verdict;
      return _exhaustive;
    }
  }
};

const onChecking = (state: Extract<UrlFetch, { kind: 'checking' }>, event: UrlFetchEvent): UrlFetch => {
  switch (event.kind) {
    case 'checked':
      return onChecked(state, event.verdict);
    case 'responded':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onFetching = (state: Extract<UrlFetch, { kind: 'fetching' }>, event: UrlFetchEvent, maxBytes: number): UrlFetch => {
  switch (event.kind) {
    case 'checked':
      return state;
    case 'responded':
      return onResponse(state, event.response, maxBytes);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** `maxBytes` refuses a declared length over the cap before any byte is read. */
export const transition = (state: UrlFetch, event: UrlFetchEvent, maxBytes: number): UrlFetch => {
  switch (state.kind) {
    case 'checking':
      return onChecking(state, event);
    case 'fetching':
      return onFetching(state, event, maxBytes);
    case 'fetched':
    case 'failed':
      return state;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: UrlFetch): readonly UrlFetchEffect[] => {
  switch (state.kind) {
    case 'checking':
      return [{ kind: 'check', url: state.url }];
    case 'fetching':
      return [{ kind: 'request', url: state.url }];
    case 'fetched':
    case 'failed':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
