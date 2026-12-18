import { createIsomorphicFn, getGlobalStartContext } from '@tanstack/react-start';
import type { ApiFetch } from './client';
import { apiFetchFromContext } from './server-fetch';

const browserFetch: ApiFetch = async (input, init) => fetch(input, init);

/** The fetch the API client uses: in-process during SSR, the browser's fetch after hydration. */
export const getApiFetch = createIsomorphicFn()
  .server((): ApiFetch => apiFetchFromContext(getGlobalStartContext()))
  .client((): ApiFetch => browserFetch);
