---
paths:
  - "apps/web/src/routes/**/*.tsx"
  - "packages/ui/**/*.tsx"
---

# Semantic HTML

Use semantic HTML elements to establish document structure and accessibility.

## Section landmarks

Every visible content region must be wrapped in a landmark element:

| Element     | Use for                                                               |
| ----------- | --------------------------------------------------------------------- |
| `<main>`    | Page primary content (one per page, wraps sections)                   |
| `<section>` | Thematic grouping (スレ一覧、検索結果)                                |
| `<article>` | Self-contained, independently distributable content (1 つのレス、スレのカード) |
| `<header>`  | Site or section header (サイトのヘッダ、レスのヘッダ)                  |
| `<footer>`  | Site or section footer                                                |
| `<nav>`     | Primary or secondary navigation (板一覧、パンくず)                    |
| `<aside>`   | Tangentially related content                                          |

Do not use `<div>` as a top-level content region. `<div>` is for layout grouping only.

## Heading hierarchy

- Every `<section>` and `<article>` must contain a heading element (`<h1>`-`<h6>`), or be labelled by one with `aria-labelledby`
- The page must have exactly one `<h1>`（スレ画面ならスレタイ、板画面なら板名）
- Headings must not skip levels (e.g. `<h2>` followed by `<h4>`)
- If the heading is visually hidden, use `srOnly` from Panda CSS — never `display: none` or `visibility: hidden`

## BBS の形

```tsx
// 板一覧
<nav aria-label="板一覧">
  <ul>
    {boards.map((board) => (
      <li key={board.slug}>
        <Link href={`/${board.slug}`}>{board.title}</Link>
      </li>
    ))}
  </ul>
</nav>

// スレ画面: 1 つの <main>、<h1> はスレタイ、レスは 1 件ずつ <article>
<main>
  <h1>{thread.title}</h1>
  <ol>
    {posts.map((post) => (
      <li key={post.no}>
        <article aria-labelledby={`post-${post.no}`}>
          <header id={`post-${post.no}`}>
            <span>{post.no}</span> <span>{post.author.name}</span>
            {post.author.trip !== undefined ? <span>◆{post.author.trip}</span> : null}
            <time dateTime={post.createdAt}>{formatted}</time>
          </header>
          <PostBody markdown={post.body} />
        </article>
      </li>
    ))}
  </ol>
</main>

// 新着バッジ: 支援技術に件数の変化を伝える
<div role="status" aria-live="polite">新着 {count} 件</div>
```

```tsx
// Bad — div as content region
<div className={s.thread}>
  {/* missing landmark and heading */}
</div>

// Bad — heading skip
<h2>Section</h2>
<h4>Subsection</h4>  {/* skipped h3 */}
```
