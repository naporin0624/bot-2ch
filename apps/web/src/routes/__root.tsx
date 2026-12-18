import { HeadContent, Outlet, Scripts, createRootRouteWithContext, useRouter } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { type ReactNode, useCallback } from 'react';
import { Button, Link, RouterProvider } from 'react-aria-components';
import { PageMain } from '../components/page-main';
import { SiteLayout } from '../components/site-layout';
import { ApiClientProvider } from '../features/api/api-context';
import { SITE_NAME } from '../features/route/page';
import type { RouterContext } from '../router';
import stylesURL from '../styles.css?url';

declare module 'react-aria-components' {
  interface RouterConfig {
    href: string;
  }
}

const RootDocument = ({ children }: { readonly children: ReactNode }) => (
  <html lang="ja">
    <head>
      <HeadContent />
    </head>
    <body>
      {children}
      <Scripts />
    </body>
  </html>
);

const RootComponent = () => {
  const router = useRouter();
  const { api } = Route.useRouteContext();
  const useHref = useCallback((href: string) => router.buildLocation({ to: href }).href, [router]);
  const handleNavigate = useCallback(async (href: string) => router.navigate({ to: href }), [router]);
  return (
    <RootDocument>
      <RouterProvider navigate={handleNavigate} useHref={useHref}>
        <ApiClientProvider client={api}>
          <SiteLayout>
            <Outlet />
          </SiteLayout>
        </ApiClientProvider>
      </RouterProvider>
    </RootDocument>
  );
};

const NotFound = () => (
  <PageMain>
    <h1>ページが見つかりません</h1>
    <p>
      板かスレッドが削除されたか、URL が違います。<Link href="/">板の一覧へ戻る</Link>
    </p>
  </PageMain>
);

const RouteError = ({ reset }: ErrorComponentProps) => {
  const handleRetry = useCallback(() => reset(), [reset]);
  return (
    <PageMain>
      <h1>読み込めませんでした</h1>
      <p>時間をおいてもう一度お試しください。</p>
      <Button onPress={handleRetry}>もう一度読み込む</Button>
    </PageMain>
  );
};

export const Route = createRootRouteWithContext<RouterContext>()({
  notFoundComponent: NotFound,
  errorComponent: RouteError,
  head: () => ({
    meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { name: 'color-scheme', content: 'dark' }, { title: SITE_NAME }],
    links: [{ rel: 'stylesheet', href: stylesURL }],
  }),
  component: RootComponent,
});
