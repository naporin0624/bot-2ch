---
paths:
  - "apps/web/src/**/*.tsx"
  - "packages/ui/**/*.tsx"
---

# Rendering Optimization

Patterns for optimizing rendering in React. Split component boundaries appropriately to minimize update scope. スレは長くなり、新着レスが末尾に追記され続けるので、追記で既存のレスを描き直さないことが一番効く。

React Compiler を `apps/web` / `packages/ui` の build で有効にした場合、手書きの `memo` / `useMemo` / `useCallback` の多くは不要になる（それでも oxlint の jsx-no-bind 系は deny のまま）。有効かどうかは各 package の vite / babel 設定を見て判断する。

Bad examples below that use inline arrow handlers are also violations of jsx-no-bind; see `react.md`.

## Core Principle

Each piece of state should be owned by the smallest component possible. Only components that depend on changed state should re-render.

## Separating Read-Only / Write-Only Concerns

For **read-only** or **write-only** cases, separate components to prevent unnecessary re-renders:

```tsx
// Bad - The whole form re-renders on every keystroke of the body
const PostForm = () => {
  const [body, setBody] = useState('');
  return (
    <form>
      <BodyField value={body} onChange={setBody} />
      <ImagePicker />
      <SubmitButton />
    </form>
  );
};

// Good - The field owns its own draft; siblings that don't read it stay still
const BodyField = () => {
  const [body, setBody] = useState('');
  return <TextArea value={body} onChange={setBody} />;
};
```

## Component Boundary Splitting

Split frequently updating parts into smaller components to limit re-render scope:

```tsx
// Bad - The whole thread page re-renders when the new-posts count changes
const ThreadPage = () => {
  const newCount = useNewPostsCount(threadID);
  return (
    <main>
      <ThreadHeader />
      <PostList />
      <NewPostsBadge count={newCount} />
    </main>
  );
};

// Good - Isolate frequently updating state into its own component
const ThreadPage = () => (
  <main>
    <ThreadHeader />
    <PostList />
    <NewPostsBadge /> {/* reads the count itself */}
  </main>
);
```

## Pass Primitives to Memoized Children

Pass the primitive fields a child needs, not the whole object, so `memo` can skip it when unrelated fields change:

```tsx
// Bad - re-renders whenever any field of post changes
const PostHeader = memo(({ post }: { readonly post: Post }) => <span>{post.author.name}</span>);

// Good - primitive props
const AuthorName = memo(({ name }: { readonly name: string }) => <span>{name}</span>);
```

## List Optimization with React.memo + Key

追記で既存のレスを描き直さない。安定した `key`（レス番 `no`）と `memo` と `useCallback` を揃える:

```tsx
// Bad - All posts re-render when a new post is appended
const PostList = ({ posts, onAnchorPress }: PostListProps) => (
  <ol>
    {posts.map((post) => (
      <li key={post.no}>
        <button onClick={() => onAnchorPress(post.no)}>{post.no}</button>
        <PostBody markdown={post.body} />
      </li>
    ))}
  </ol>
);

// Good - Individual posts are memoized
const PostList = ({ posts, onAnchorPress }: PostListProps) => (
  <ol>
    {posts.map((post) => (
      <PostItem key={post.no} post={post} onAnchorPress={onAnchorPress} />
    ))}
  </ol>
);

const PostItem = memo(({ post, onAnchorPress }: PostItemProps) => {
  const handlePress = useCallback(() => {
    onAnchorPress(post.no);
  }, [post.no, onAnchorPress]);

  return (
    <li>
      <Button onPress={handlePress}>{post.no}</Button>
      <PostBody markdown={post.body} />
    </li>
  );
});
```

`onAnchorPress` は親で `useCallback` にする。index を `key` にしない（oxlint `react/no-array-index-key`）。差分を TanStack Query のキャッシュに追記するときは、既存のレスの object を作り直さず、配列の末尾だけを足す。

## Heavy Computation: useMemo

Don't perform heavy computation during every render. Memoize the result:

```tsx
// Bad - Markdown is parsed on every render
const PostBody = ({ markdown }: PostBodyProps) => {
  const tree = parseMarkdown(markdown);
  return <MarkdownTree tree={tree} />;
};

// Good - Memoized computation
const PostBody = ({ markdown }: PostBodyProps) => {
  const tree = useMemo(() => parseMarkdown(markdown), [markdown]);
  return <MarkdownTree tree={tree} />;
};
```

## When to Optimize

| Situation                         | Recommendation                                 |
| --------------------------------- | ---------------------------------------------- |
| Properties change independently   | Pass primitives to memoized children           |
| Appending / updating list items   | `React.memo` + stable `key` + `useCallback`    |
| Write-only interaction            | Split into separate component                  |
| Frequently updating parts         | Component boundary splitting                   |
| Heavy derived value               | `useMemo`                                      |
| Properties always change together | No optimization needed (overhead is wasteful)  |
