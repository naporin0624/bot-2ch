---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
  - "tests/**/*.ts"
---

# Functional Programming Patterns

## Immutable Rules

This project follows functional programming principles with immutable data patterns.

### Absolutely Forbidden

- **`let` for values that never change** - Use `const`; `let` is only for mutable state (see below)
- **Single-slot wrappers `{ current: T }` / `{ value: T }` / `{ ref: T }`** - Use `let` instead (see below)
- **IIFE (Immediately Invoked Function Expression)** - Extract a named helper function instead
- **Non-null assertion operator (`!`)** - Use proper null checks instead
- **`forEach()` method** - Use `for...of` loops or array methods that return values
- **`any` type** - Use `unknown` for truly unknown data, or define proper types

### Mutable State: `let`, Not a Wrapper Object

値を後から差し替える必要がある状態は、`let` で宣言する。`const` を守るためだけにオブジェクトで包まない。

```typescript
// ✅ Correct — the binding itself is the mutable slot
let state: ConnectionState = { kind: 'idle' };
state = transition(state, event);

// ❌ Forbidden — a wrapper whose only job is to dodge `let`
const stateRef: { current: ConnectionState } = { current: { kind: 'idle' } };
stateRef.current = transition(stateRef.current, event);
```

#### Where `let` is allowed

| Scope | 例 |
| --- | --- |
| Factory 関数・クロージャの中 | タイマー ID、オートマトンの現在の state（[state-machines.md](./state-machines.md) のドライバ）、release 待ちの resource 群 |
| モジュールの最上位（モジュール自体が 1 つのインスタンスとして動く場所） | Worker のエントリーファイル、ブラウザ側の entry で 1 つだけ作る client |

上記以外のモジュールの最上位では、状態を factory に閉じ込めてから、その中で `let` を使う。

**Worker の isolate はリクエストをまたいで再利用される。** モジュール最上位の `let` に、リクエストごとのデータ（`env`、`ExecutionContext`、ユーザー、リクエストの中身）を入れない。リクエストの間で漏れる。詳しくは [design-principles.md の "No Module-Level Request State"](./design-principles.md) を参照。

#### Why

- 包んだオブジェクトは「値」ではなく「入れ物」を `const` にしているだけで、可変であることは変わらない。`let` の方が、可変だという事実をそのまま読み手に伝える
- `xxxRef.current` / `xxxRef.value` という 1 段の間接参照が、読む側にも書く側にも毎回付いて回る
- `undefined` で初期化した `let` は、TypeScript の制御フロー解析で絞り込まれる。ラッパーのプロパティは関数呼び出しをまたぐと絞り込みが外れやすい

React の `useRef` は React が管理する入れ物なので、このルールの対象外（ただし非同期データの置き場には使わない。[declarative-data-loading.md](./declarative-data-loading.md) を参照）。

#### Closures must read the binding, not a snapshot

`let` の値を他のモジュールに渡すときは、値そのものではなく getter を渡す。値を渡すと、その時点のスナップショットになり、後の差し替えが伝わらない。

```typescript
// ✅ Correct — reads the current binding every call
const view = createConnectionView({ getState: () => state });

// ❌ Wrong — captures whatever state was at construction time (stale after the next transition)
const view = createConnectionView({ state });
```

#### Exception: acquire / release resources

「取得して後で release する resource」(unsubscriber, disposable, abort controller など) は、単一の値の `let` ではなく `let xs: readonly T[] = []` の再代入で集め、冪等に cleanup する。配列はその場で書き換えない（`push` / `splice` / `length = 0` を使わない）。詳細は [idempotent-cleanup.md](./idempotent-cleanup.md) を参照。

### No IIFE — Extract Named Helper

When converting `let` + `if/else` to `const`, extract a named helper function instead of using an IIFE.

```typescript
// ✅ Correct - named helper function
const resolveAuthorLabel = (author: Author): string => {
  if (author.trip !== undefined) return `${author.name}◆${author.trip}`;
  return author.name;
};

const label = resolveAuthorLabel(author);

// ❌ Forbidden - IIFE
const label = (() => {
  if (author.trip !== undefined) return `${author.name}◆${author.trip}`;
  return author.name;
})();
```

### Variable Declaration

```typescript
// Use const for values that are computed once
const value = condition ? calculateValue() : undefined;

// Derive new data instead of mutating it (mutable state slots use let — see above)
const updatedArray = [...originalArray, newItem];
const updatedObject = { ...original, property: newValue };
```

### Array/Object Updates with Spread Operator

```typescript
// Adding to array (Array.prototype.push is banned by oxlint)
const newArray = [...existingArray, newItem];

// Updating object
const newObject = { ...existingObject, updatedField: newValue };

// Removing from array (filter creates new array)
const filtered = array.filter((item) => item.id !== targetID);
```

### Safe Array Access

```typescript
// Destructure first item (noUncheckedIndexedAccess is on)
const [firstPost] = posts;
if (firstPost !== undefined) {
  render(firstPost.body);
}

// Use optional chaining for nested access
const value = array[0]?.nested?.property;
```

### Loop Implementation

- Use `map` / `filter` / `reduce` for data transformations
- Use `for...of` for side effects (and for sequential `await`, since `Promise.all` is banned)

```typescript
// Side effects
for (const ws of sockets) {
  ws.send(data);
}

// When index is needed
for (const [index, image] of images.entries()) {
  upload(index, image);
}

// Transformation (prefer map/filter/reduce)
const excerpts = posts.map((post) => post.excerpt);
const visible = posts.filter((post) => post.state === 'visible');
const totalBytes = images.reduce((acc, image) => acc + image.bytes, 0);
```

### Functional Composition

Transform data through function composition:

```typescript
// y = f(x) pattern
const processData = (input: RawData): ProcessedData => transform(input);

// z = g(f(x)) pattern - compose transformations
const result = finalTransform(intermediateTransform(input));

// Or chain Results for fallible steps
const pipeline = (input: Input) =>
  validate(input)
    .andThen(normalize)
    .andThen(transform)
    .andThen(format);
```

### Pure Functions

- Functions should have no side effects
- Same input always produces same output
- Side effects should be isolated to the edges of the system (Hono handlers, MCP tool handlers, repositories, DO handlers)

`packages/domain` must stay pure: no I/O, no `Date.now()` / `crypto.randomUUID()` / `Math.random()` inside (take them as arguments), no globals. It is the mutation-testing (`@mizchi/mutator`) and quint target, and both rely on deterministic input → output. Details: [packages-domain.md](./packages-domain.md).

## Side Effects Placement

All global side effects MUST be placed in the root `index.ts` (entry) file of each module or app.

### What Are Global Side Effects?

- Setting global defaults
- Polyfills
- Global CSS imports
- Global state initialization

### Correct Pattern

```typescript
// The app's client / root entry (e.g. the root route module)
import './polyfills';            // global side effects - ONLY here
import '#styled/styles.css';     // global CSS - ONLY here
```

### Forbidden Pattern

```typescript
// a leaf component file
import '#styled/styles.css';    // NEVER import global CSS / polyfills in a leaf file
```

### Why This Matters

1. **Predictability**: Side effects in root files are executed once at import time
2. **Order Control**: Root files are imported first, ensuring proper initialization order
3. **Debugging**: Easy to find all global setup in one place
4. **Testing**: Easier to mock/override global state for tests

### Checklist

When writing code that requires global setup:

1. Add the setup code to the module's root `index.ts`
2. Export any configured instances for use elsewhere
3. Import the configured instance instead of the raw library

## Utility Function Patterns

Layout follows [colocation.md](./colocation.md) (`<fn-name>.ts` + `<fn-name>.test.ts` side by side).

### Pure Functions Only

All utility functions MUST be pure:

- No side effects
- Same input always produces same output
- No external state dependencies

```typescript
// Good: Pure function
export const toExcerpt = (body: string, maxChars: number): string => {
  // Transform input to output deterministically
};

// Bad: Side effect
export const toExcerpt = (body: string, maxChars: number): string => {
  console.warn('making excerpt'); // Side effect!
  // ...
};

// Bad: External dependency
let excerptLength = 280;
export const toExcerpt = (body: string): string => {
  return body.slice(0, excerptLength); // Depends on mutable state!
};
```

### Function Signature Guidelines

#### Explicit Input/Output Types

```typescript
// Good: Clear types
export const parseCursor = (raw: string): Result<Cursor, InvalidCursorError> => {
  // ...
};

// Bad: Implicit any
export const parseCursor = (raw) => {
  // ...
};
```

#### Use Result Type for Fallible Operations

Errors are classes (see the `modeling-errors-as-classes` skill). For composing Results (`andThen`, `orElse`, where to `match`), see the `chaining-neverthrow-results` skill.

```typescript
import { type Result, ok, err } from 'neverthrow';

export class InvalidJSONError extends Error {
  override readonly name = 'InvalidJSONError';
}

// Good: Explicit failure handling
export const parseJSON = (input: string): Result<unknown, InvalidJSONError> => {
  try {
    return ok(JSON.parse(input));
  } catch (error) {
    return err(new InvalidJSONError(String(error), { cause: error }));
  }
};

// Bad: Throws exception
export const parseJSON = (input: string): unknown => {
  return JSON.parse(input); // Throws on invalid input
};
```

### Composition Pattern

Design utils for composition:

```typescript
// Small, focused functions
export const trim = (s: string): string => s.trim();
export const lowercase = (s: string): string => s.toLowerCase();
export const normalize = (s: string): string => s.normalize('NFC');

// Compose for complex operations
export const normalizeSlug = (input: string): string =>
  normalize(lowercase(trim(input)));
```

### Testing Utilities

Test all edge cases (mutator will find the ones you missed). Compare whole Results, don't branch on `isOk()` ([testing.md](./testing.md)):

```typescript
describe('parseCursor', () => {
  it('parses a valid cursor', () => {
    expect(parseCursor('42')).toEqual(ok({ afterNo: 42 }));
  });

  it('rejects a non-numeric cursor', () => {
    expect(parseCursor('abc')).toEqual(err(new InvalidCursorError('abc')));
  });

  it('handles boundaries', () => {
    // 0, negative, max post number, etc.
  });
});
```
