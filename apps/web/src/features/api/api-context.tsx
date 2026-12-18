import { type ReactNode, createContext, use } from 'react';
import type { ApiClient } from './client';

const ApiClientContext = createContext<ApiClient | undefined>(undefined);

export const ApiClientProvider = ({ client, children }: { readonly client: ApiClient; readonly children: ReactNode }) => <ApiClientContext value={client}>{children}</ApiClientContext>;

export class MissingApiClientError extends Error {
  override readonly name = 'MissingApiClientError';

  constructor() {
    super('useApiClient needs an ApiClientProvider above it');
  }
}

/** The API client the router built for this request (SSR) or page (browser). */
export const useApiClient = (): ApiClient => {
  const client = use(ApiClientContext);
  if (client === undefined) throw new MissingApiClientError();
  return client;
};
