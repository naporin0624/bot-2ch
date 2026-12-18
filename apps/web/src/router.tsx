import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query';
import { NotFound, RouteError } from './components/route-fallbacks';
import { getApiFetch } from './features/api/api-fetch';
import { type ApiClient, createApiClient } from './features/api/client';
import { routeTree } from './routeTree.gen';

export type RouterContext = {
  readonly queryClient: QueryClient;
  readonly api: ApiClient;
};

/** A new router, QueryClient and API client per request on the server (no cache shared between requests). */
export const getRouter = () => {
  const queryClient = new QueryClient();
  const context: RouterContext = { queryClient, api: createApiClient(getApiFetch()) };
  const router = createRouter({
    routeTree,
    context,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: RouteError,
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
};

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
