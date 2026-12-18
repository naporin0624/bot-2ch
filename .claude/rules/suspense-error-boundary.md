---
paths:
  - "apps/web/src/**/*.tsx"
  - "packages/ui/**/*.tsx"
---

# Suspense & ErrorBoundary Pattern

When using hooks that suspend (`useSuspenseQuery`), set fine-grained Suspense/ErrorBoundary boundaries.

## Basic Pattern

```tsx
import { Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';

// Wrap each data-fetching component in its own boundary
<ErrorBoundary fallback={<ErrorFallback />}>
  <Suspense fallback={<PostListSkeleton />}>
    <PostList />
  </Suspense>
</ErrorBoundary>;
```

## Route Components Pattern

TanStack Start の route ごとに、その route だけで使う component を `-components/` に置く（`-` で始まる file / directory は router が route として扱わない）。`_` で始めると pathless layout route の意味になるので使わない。

```
apps/web/src/routes/
├── __root.tsx
├── index.tsx                   # / 板一覧
└── $board/
    ├── index.tsx               # /$board スレ一覧
    ├── $threadId.tsx           # /$board/$threadId スレ
    └── -components/            # route 専用の component
        ├── post-list/
        │   └── index.tsx       # Component with own Suspense boundary
        └── new-posts-badge/
            └── index.tsx
```

### Route-level vs fine-grained boundaries

- route の `pendingComponent` / `errorComponent` は loader の失敗・待ちを受ける最後の砦。ここだけに頼らない
- 画面の中で独立して suspend する部分（スレ本文、関連スレ、検索結果）は、それぞれ `ErrorBoundary` + `Suspense` で囲む

## ErrorBoundary Props

| Pattern                  | Use Case                     |
| ------------------------ | ---------------------------- |
| `fallback` prop          | Simple static fallback       |
| `FallbackComponent` prop | Component showing error info |
| `onError` prop           | Error logging                |
| `onReset` prop           | Retry handling               |

### fallback (static)

```tsx
<ErrorBoundary fallback={<p>読み込めませんでした</p>}>
  <Component />
</ErrorBoundary>
```

### FallbackComponent (dynamic)

```tsx
const ErrorFallback = ({ error, resetErrorBoundary }: FallbackProps) => (
  <div role="alert">
    <p>Error: {error.message}</p>
    <Button onPress={resetErrorBoundary}>Retry</Button>
  </div>
);

<ErrorBoundary FallbackComponent={ErrorFallback}>
  <Component />
</ErrorBoundary>;
```

`packages/ui` の `@bot-2ch/ui/error-fallback` があればそれを使う。

## Reset Patterns

### Basic: resetErrorBoundary

Calling `resetErrorBoundary` in FallbackComponent resets the ErrorBoundary and re-renders children. ただし TanStack Query は失敗した query をキャッシュに持ったままなので、query の reset と組で使う（次節）。

### Combining with TanStack Query

`useSuspenseQuery` で失敗した query は、`QueryErrorResetBoundary`（または `useQueryErrorResetBoundary`）の `reset` を `onReset` に渡して再試行させる:

```tsx
import { QueryErrorResetBoundary } from '@tanstack/react-query';

const PostListSection = ({ threadID }: { threadID: string }) => (
  <QueryErrorResetBoundary>
    {({ reset }) => (
      <ErrorBoundary FallbackComponent={ErrorFallback} onReset={reset}>
        <Suspense fallback={<PostListSkeleton />}>
          <PostList threadID={threadID} />
        </Suspense>
      </ErrorBoundary>
    )}
  </QueryErrorResetBoundary>
);
```

```tsx
// hook form
const PostListSection = ({ threadID }: { threadID: string }) => {
  const { reset } = useQueryErrorResetBoundary();
  return (
    <ErrorBoundary FallbackComponent={ErrorFallback} onReset={reset}>
      <Suspense fallback={<PostListSkeleton />}>
        <PostList threadID={threadID} />
      </Suspense>
    </ErrorBoundary>
  );
};
```

特定の query だけを捨てて取り直したいときは、`onReset` で `queryClient.resetQueries({ queryKey })` を呼ぶ（`useCallback` で包む）。

### resetKeys: Auto Reset

ErrorBoundary automatically resets when `resetKeys` values change. route params が変わったら境界を戻す:

```tsx
<ErrorBoundary FallbackComponent={ErrorFallback} resetKeys={[threadID]} onReset={reset}>
  <Suspense fallback={<PostListSkeleton />}>
    <PostList threadID={threadID} />
  </Suspense>
</ErrorBoundary>
```

### useErrorBoundary Hook

For programmatically throwing errors:

```tsx
import { useCallback } from 'react';
import { useErrorBoundary } from 'react-error-boundary';

const Component = () => {
  const { showBoundary } = useErrorBoundary();

  const handlePress = useCallback(async () => {
    try {
      await riskyOperation();
    } catch (error) {
      showBoundary(error); // Propagate to ErrorBoundary
    }
  }, [showBoundary]);

  return <Button onPress={handlePress}>Execute</Button>;
};
```

## Suspense trigger

```tsx
// -components/post-list/index.tsx
const PostList = ({ threadID }: { threadID: string }) => {
  const { data: posts } = useSuspenseQuery(threadPostsQuery(threadID)); // Suspense trigger
  return (
    <ol>
      {posts.map((post) => (
        <PostItem key={post.no} post={post} />
      ))}
    </ol>
  );
};
```

route の loader が同じ query を先に温めておけば、SSR では suspend せずに描画される（`tanstack-router.md`）。

## Guidelines

- **Isolate suspending components**: Wrap each data-fetching component in its own Suspense boundary
- **Granular fallbacks**: Each boundary should have an appropriate loading state (skeleton は hook を持たない pure component)
- **Error isolation**: Use ErrorBoundary to prevent one failing component from breaking the entire page
- **Avoid page-level only**: Don't rely solely on route-level `pendingComponent` / `errorComponent`; break down into smaller boundaries

## Anti-patterns

```tsx
// ❌ Bad - Entire page wrapped in single boundary
const ThreadPage = () => (
  <Suspense fallback={<Loading />}>
    <ThreadHeader /> {/* Does not suspend */}
    <PostList /> {/* Suspends */}
    <RelatedThreads /> {/* Suspends */}
  </Suspense>
);

// ✅ Good - Each suspending component has its own boundary
const ThreadPage = () => (
  <>
    <ThreadHeader />
    <ErrorBoundary fallback={<ErrorMessage />}>
      <Suspense fallback={<PostListSkeleton />}>
        <PostList />
      </Suspense>
    </ErrorBoundary>
    <ErrorBoundary fallback={<ErrorMessage />}>
      <Suspense fallback={<RelatedThreadsSkeleton />}>
        <RelatedThreads />
      </Suspense>
    </ErrorBoundary>
  </>
);
```

## References

- [react-error-boundary](https://github.com/bvaughn/react-error-boundary)
- [TanStack Query: Suspense / QueryErrorResetBoundary](https://tanstack.com/query/latest/docs/framework/react/guides/suspense)
