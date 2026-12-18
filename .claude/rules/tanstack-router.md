---
paths:
  - 'apps/web/src/routes/**/*.{ts,tsx}'
  - 'apps/web/src/router.tsx'
---

# TanStack Router Rules (TanStack Start)

`apps/web` は TanStack Start の **ファイルベースルーティング** を使う（SSR on Workers）。下の API 名は TanStack の現行ドキュメントに合わせている。書く前に `apps/web/package.json` の版と、既存の `router.tsx` / `__root.tsx` を確認する。

## Router Architecture

```
apps/web/src/
├── router.tsx               # getRouter(): QueryClient と router を組む
├── routeTree.gen.ts         # 生成物。手で編集しない（commit はする）
└── routes/
    ├── __root.tsx           # document shell + RouterProvider（React Aria）
    ├── index.tsx            # /            板一覧
    ├── search.tsx           # /search
    └── $board/
        ├── index.tsx        # /$board      スレ一覧
        ├── $threadId.tsx    # /$board/$threadId  スレ
        └── -components/     # route 専用の component（`-` で始まると route にならない）
```

- route ファイルは `createFileRoute('<path>')` で `Route` を export する。path の文字列は generator が管理する
- `_` で始まる名前は pathless layout の意味になる。component 置き場には `-` を使う
- code splitting は bundler plugin に任せる。`React.lazy` で route を手で分けない

## Router Setup

```tsx
// router.tsx
import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query';
import { routeTree } from './routeTree.gen';

export const getRouter = () => {
  const queryClient = new QueryClient();
  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: 'intent',
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
};
```

`getRouter` はリクエストごとに新しい router と QueryClient を返す（SSR でリクエスト間にキャッシュを漏らさない）。

## Data Loading: loader + useSuspenseQuery

データは route の `loader` でキャッシュに入れ、component は `useSuspenseQuery` で読む。`useEffect` + `useState` で取らない（`react.md`）。

```tsx
// routes/$board/$threadId.tsx
export const Route = createFileRoute('/$board/$threadId')({
  loader: ({ context, params }) => context.queryClient.query(threadPostsQuery(params.threadId)),
  component: () => {
    const { threadID } = Route.useParams();
    return <ThreadView threadID={threadID} />;
  },
});

// -components/thread-view/index.tsx
const ThreadView = ({ threadID }: { threadID: string }) => {
  const { data: posts } = useSuspenseQuery(threadPostsQuery(threadID));
  // ...
};
```

- `threadPostsQuery` は `queryOptions(...)` で 1 か所に定義し、loader と component で同じものを使う
- loader では `queryClient.query(...)` を使う（古い版の TanStack Query では `ensureQueryData`。新しい版では deprecated）
- params は `Route.useParams()` で読む。`$board` / `$threadId` を文字列で切り出さない
- 新着の追記は loader ではなく WebSocket の合図から行う（`react.md` の Subscribe to Signals）

## React Aria Integration

React Aria components (`Link`, `Tab`, `Breadcrumbs`, etc.) integrate with TanStack Router via `RouterProvider`.

```tsx
// routes/__root.tsx (component 部分)
import { Outlet, useRouter } from '@tanstack/react-router';
import { RouterProvider } from 'react-aria-components';
import { useCallback } from 'react';

declare module 'react-aria-components' {
  interface RouterConfig {
    href: string;
  }
}

const RootComponent = () => {
  const router = useRouter();

  const useHref = useCallback((href: string) => router.buildLocation({ to: href }).href, [router]);
  const handleNavigate = useCallback((href: string) => router.navigate({ to: href }), [router]);

  return (
    <RouterProvider navigate={handleNavigate} useHref={useHref}>
      <Outlet />
    </RouterProvider>
  );
};
```

`__root.tsx` は document shell（`<HeadContent />` を `<head>`、`<Scripts />` を `<body>` の末尾）も持つ。形は Start の版に合わせる。

### Which Link to Use

| Component                            | Use Case                                              |
| ------------------------------------ | ----------------------------------------------------- |
| `Link` from `react-aria-components`  | Accessible links with ARIA support, styled components |
| `Link` from `@tanstack/react-router` | Type-safe `to` prop with params, preloading           |

Prefer React Aria `Link` for UI components. Use TanStack Router `Link` when you need type-safe route parameters:

```tsx
<Link to="/$board/$threadId" params={{ board, threadId: threadID }}>{title}</Link>
```

## Suspense Fallback

`pendingComponent` や `<Suspense fallback>` に渡す component は hook を持たない pure component にする（hook が suspend すると fallback ごと止まる）。

```tsx
const PageLoadingFallback = () => <div className={styles.pageLoading}>読み込み中…</div>;
```

## Forbidden Patterns

| Pattern                                   | Reason                                             |
| ----------------------------------------- | -------------------------------------------------- |
| Editing `routeTree.gen.ts`                | Generated; overwritten on the next dev / build     |
| `useEffect` + `useState` for route data   | Use `loader` + `useSuspenseQuery`                  |
| Untyped `to` strings / hand-built paths   | Loses type safety; use `to` + `params`             |
| Manual `React.lazy` for routes            | Splitting is the bundler plugin's job              |
| Hooks in Suspense / pending fallback      | Causes infinite suspend loop                       |
| `function` declarations                   | Use arrow functions only                           |

## DevTools

DevTools を入れるなら開発時だけ描画する（`import.meta.env.DEV`）。本番の Worker のバンドルに入れない。
