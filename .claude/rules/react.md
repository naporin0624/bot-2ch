---
paths:
  - "apps/web/src/**/*.tsx"
  - "packages/ui/**/*.tsx"
---

# React Conventions

## useEffect Restrictions (ULTRA STRICT)

### NEVER Use useEffect For:

- Data fetching（route の `loader` + TanStack Query の `useSuspenseQuery` を使う。`tanstack-router.md`）
- State synchronization
- Derived state calculations
- Subscribing to external stores (use `useSyncExternalStore`)

### Absolutely Forbidden Pattern

```typescript
// FORBIDDEN: useEffect + useState for data fetching
const ThreadView = ({ threadID }: { threadID: string }) => {
  const [posts, setPosts] = useState<Post[]>([]);

  useEffect(() => {
    fetchPosts(threadID).then(setPosts); // NEVER DO THIS
  }, [threadID]);
};

// REQUIRED: the loader warms the cache, the component reads it with Suspense
const ThreadView = ({ threadID }: { threadID: string }) => {
  const { data: posts } = useSuspenseQuery(threadPostsQuery(threadID));
};
```

### When useEffect IS Acceptable

Only for imperative DOM operations or subscribing to an event source, with mandatory justification comment:

```typescript
useEffect(() => {
  // USEEFFECT_JUSTIFICATION: Required for imperative DOM focus
  // Cannot use Suspense as this is direct DOM manipulation
  inputRef.current?.focus();
}, []);
```

Effects do not run during SSR. WebSocket / `window` / `document` へのアクセスは effect か event handler の中だけに置く。`useSyncExternalStore` を使うときは `getServerSnapshot` を必ず渡す。

### Subscribe to Signals, Don't Watch Derived State

ThreadRoom DO から来る `{ type: 'posted', threadID, lastNo }` のような合図で **命令的な動作**（差分 fetch して末尾に追記、末尾にいれば追従スクロール）をするときは、合図の source を `USEEFFECT_JUSTIFICATION` 付きの effect で直接購読し、cleanup で unsubscribe を返す。合図を counter の state に入れて、別の `useEffect` でその state を見張らない。それは禁止している「state を見張る useEffect」で、一度きりの動作を派生 state として扱い、`0` のような番兵値を漏らし、関係ない再描画でも走る。

```typescript
// ❌ Forbidden — signal bounced through a counter state, watched by useEffect
const [signal, setSignal] = useState(0);
useEffect(() => subscribeThread(threadID, () => setSignal((n) => n + 1)), [threadID]);
useEffect(() => {
  if (signal === 0) return; // sentinel guard — smell
  void appendNewPosts();
}, [signal]);
```

```typescript
// ✅ Correct — subscribe at the edge and dispatch an event into the stream automaton.
// The automaton's transition sets targetNo; fx(state) decides the pull (rules/state-machines.md).
const stream = useThreadStream(threadID); // driver: state = transition(state, event); run fx(state)

useEffect(() => {
  // USEEFFECT_JUSTIFICATION: subscribe to the ThreadRoom "posted" signal. The callback only dispatches; no promise here.
  return subscribeThread(threadID, (signal) => {
    stream.dispatch({ kind: 'signaled', lastNo: signal.lastNo });
  });
}, [threadID, stream]);
```

合図はデータを運ばず「いつ取りに行くか」だけを表す（設計書 §2.3）。本文は TanStack Query のキャッシュに入れ、`invalidateQueries` で全件を取り直さない（§9）。「新着 N 件」のバッジはキャッシュの件数と読んでいる位置から導く値なので、state に複製しない。

## Event Handler Rules (jsx-no-bind)

oxlint の `react-perf/jsx-no-new-function-as-prop` / `jsx-no-new-object-as-prop` / `jsx-no-new-array-as-prop` が deny。

### Forbidden Pattern

```typescript
// Creates new function / object on every render
<button onClick={() => handleClick()}>Click</button>
<button onClick={() => onAnchorPress(post.no)}>Click</button>
<PostBody allowedImageHosts={[origin]} />
```

### Correct Patterns

```typescript
// Function → useCallback
const handleClick = useCallback(() => {
  // Handle click
}, []);

<button onClick={handleClick}>Click</button>
```

```typescript
// Object / array passed to a child → useMemo
const allowedImageHosts = useMemo(() => [origin], [origin]);

<PostBody allowedImageHosts={allowedImageHosts} />
```

```typescript
// Extract component when parameters are needed
type AnchorLinkProps = {
  no: number;
  onAnchorPress: (no: number) => void;
};

const AnchorLink = ({ no, onAnchorPress }: AnchorLinkProps) => {
  const handlePress = useCallback(() => {
    onAnchorPress(no);
  }, [no, onAnchorPress]);

  return <Button onPress={handlePress}>&gt;&gt;{no}</Button>;
};
```

hook から返す関数・object も同じく `useCallback` / `useMemo` で安定させる。

## Promise Handling in Handlers

**FORBIDDEN**: `.then()` / `.catch()` / IIFE in event handlers

**REQUIRED**: Make `useCallback` async directly

```typescript
// ✅ Correct
const handleClick = useCallback(async () => {
  try {
    await asyncOperation();
  } catch (error) {
    console.error(error);
  }
}, []);

// ❌ Forbidden: .then/.catch
const handleClick = useCallback(() => {
  asyncOperation().then(setData).catch(setError);
}, []);

// ❌ Forbidden: IIFE
const handleClick = useCallback(() => {
  void (async () => {
    await asyncOperation();
  })();
}, []);
```

`ResultAsync` を返す処理は handler の中で `.match` してから使う（`chaining-neverthrow-results` skill）。

See also: [async-error-handling.md](./async-error-handling.md)

## Component State Philosophy

Components should be pure functions. Use `useState` only when:

1. State is internal to the component
2. State does not affect external systems
3. State cannot be derived from props

```typescript
// Valid: Internal UI state
const Disclosure = ({ children }: { children: ReactNode }) => {
  const [isOpen, setIsOpen] = useState(false);
  // ...
};

// Invalid: State that should come from props or the query cache
const ThreadCard = ({ threadID }: { threadID: string }) => {
  const [thread, setThread] = useState(null); // Should be a prop or useSuspenseQuery
};
```

## React Aria Components

Use **react-aria-components** for building accessible UI components. When unsure which component to use, reference https://react-aria.adobe.com/llms.txt for guidance.

## React Suspense & ErrorBoundary

When implementing Suspense boundaries or error handling（詳細は `suspense-error-boundary.md`）:

- **Boundary Placement**: Always pair `<Suspense>` with `<ErrorBoundary>`
- **CLS Prevention**: Use skeleton components that match the loaded content dimensions
- **Separated Skeleton Pattern**: For components using hooks (`useSuspenseQuery`, etc.), **always separate the skeleton into a pure component**

```tsx
// ❌ WRONG: Hooks are called even in loading state, causing infinite suspend
<Suspense fallback={<PostList loading />}>
  <PostList />
</Suspense>

// ✅ CORRECT: Skeleton is a separate pure component with no hooks
<Suspense fallback={<PostListSkeleton />}>
  <PostList />
</Suspense>
```

## State-Based Styling with Data Attributes

When styling changes based on component state, always map state to `data-*` attributes first, then use CSS selectors:

```typescript
// Correct - map state to data attribute, style with selector
type ButtonProps = {
  isActive: boolean;
  isLoading: boolean;
};

export const Button = ({ isActive, isLoading, ...props }: ButtonProps) => (
  <button
    {...props}
    data-active={isActive === true ? '' : undefined}
    data-loading={isLoading === true ? '' : undefined}
  />
);

// In styles.css.ts
export const button = css({
  bg: "bg.surface",
  "&[data-active]": {
    bg: "accent.base",
    color: "text.inverse",
  },
  "&[data-loading]": {
    opacity: 0.7,
    cursor: "wait",
  },
});
```

値が 2 つより多い variant は `data-status={status}` と `'&[data-status="error"]'` のように値で分ける。

```typescript
// Forbidden - conditional className based on state
<button className={cx(styles.button, isActive && styles.active)} />

// Forbidden - inline conditional styles
<button className={css({ bg: isActive ? "accent.base" : "bg.surface" })} />
<span style={{ color: isActive ? 'green' : 'red' }} />
```

### Why Data Attributes

- **Single source of truth**: State is reflected in the DOM, making debugging easier
- **CSS-only logic**: Style variations are handled entirely in CSS
- **Pseudo-class integration**: Data attributes work naturally with `:hover`, `:focus`, etc.
- **Performance**: No JavaScript re-execution for style changes
- **Testing**: Data attributes make state visible for test assertions

### React Aria Data Attributes

React Aria automatically provides data attributes for component states:

```typescript
// React Aria provides data-hovered, data-pressed, data-focused, etc.
export const button = css({
  bg: "bg.surface",
  "&[data-hovered]": {
    bg: "bg.hover",
  },
  "&[data-pressed]": {
    bg: "bg.active",
  },
  "&[data-disabled]": {
    opacity: 0.5,
    cursor: "not-allowed",
  },
});
```
