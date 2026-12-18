---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
  - "tests/**/*.ts"
---

# Function Style

## Arrow Functions Only

All top-level functions must use arrow function syntax (`const fn = () => {}`). The oxlint `func-style: ["deny", "expression"]` rule enforces this.

### Required Pattern

```typescript
// ✅ Correct - arrow function
export const toTrip = (name: string, secret: string): string => {
  return `${name}◆${hashTrip(secret)}`;
};

// ✅ Correct - React component
export const Button = ({ children, onPress }: ButtonProps) => {
  return <AriaButton onPress={onPress}>{children}</AriaButton>;
};
```

### Forbidden Pattern

```typescript
// ❌ Wrong - function declaration
export function toTrip(name: string, secret: string): string {
  return `${name}◆${hashTrip(secret)}`;
}

// ❌ Wrong - function expression with function keyword
export const toTrip = function (name: string, secret: string): string {
  return `${name}◆${hashTrip(secret)}`;
};
```

### Exception: TypeScript Function Overloads

TypeScript function overloads require `function` declarations. Disable the rule for that line:

```typescript
// oxlint-disable-next-line func-style -- overloads require function declaration
export function overloadedFn(a: string): string;
export function overloadedFn(a: number): number;
export function overloadedFn(a: string | number): string | number {
  return a;
}
```

### Why Arrow Functions?

- **Consistent syntax**: One way to write functions across the codebase
- **Lexical `this`**: Arrow functions don't have their own `this` binding
- **Concise**: Shorter syntax for simple functions
- **Hoisting**: `const` declarations aren't hoisted, making dependencies explicit

## Class Method Style

Class methods must use method shorthand syntax, not arrow function properties. Classes in this project are mostly:

- **Durable Object classes** (extending `DurableObject` from `cloudflare:workers`). `fetch` / `webSocketMessage` / `webSocketClose` / `webSocketError` / `alarm` handlers and RPC methods are written as class methods, matching the base class. An arrow property is an instance field, not a method on the prototype, so don't rely on the runtime or RPC treating it as one.
- **Error classes** (see the `modeling-errors-as-classes` skill)

### Required Pattern

```typescript
import { DurableObject } from 'cloudflare:workers';

export class ThreadRoom extends DurableObject<Env> {
  // ✅ Correct - method shorthand (runtime handler)
  async fetch(request: Request): Promise<Response> {
    return this.#accept(request);
  }

  // ✅ Correct - hibernation handler
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // ...
  }

  // ✅ Correct - RPC method
  async notify(lastNo: number): Promise<void> {
    this.#broadcast({ type: 'posted', lastNo });
  }

  // ✅ Correct - private method
  #broadcast(signal: Signal): void {
    for (const ws of this.ctx.getWebSockets()) ws.send(JSON.stringify(signal));
  }
}
```

### Forbidden Pattern

```typescript
export class ThreadRoom extends DurableObject<Env> {
  // ❌ Wrong - arrow function property (an instance field, not a prototype method)
  fetch = async (request: Request): Promise<Response> => {
    return this.#accept(request);
  };

  // ❌ Wrong - arrow function property
  #broadcast = (signal: Signal): void => {
    // ...
  };
}
```

Check the current `DurableObject` handler signatures in the Cloudflare docs (or the `durable-objects` skill) before writing them.

### Why Method Syntax in Classes?

| Aspect         | Method Syntax                       | Arrow Property                 |
| -------------- | ----------------------------------- | ------------------------------ |
| Prototype      | Shared on prototype                 | Duplicated per instance        |
| Memory         | Efficient                           | Inefficient for many instances |
| Override       | Can be overridden in subclasses     | Cannot be overridden           |
| `super` calls  | Supported                           | Not supported                  |
| `this` binding | Dynamic (use `#` for encapsulation) | Lexical                        |

### Note on `this` Binding

If you need lexical `this` binding (e.g., passing a method as a callback), bind explicitly at construction time, or wrap it at the call site (`(ws) => this.#close(ws)`). Private fields (`#`) don't require `this` binding for access.

### Combining Both Rules

Top-level functions use arrow syntax; class methods use method shorthand:

```typescript
// ✅ Correct - top-level arrow function
export const encodeSignal = (signal: Signal): string => JSON.stringify(signal);

export class ThreadRoom extends DurableObject<Env> {
  // ✅ Correct - class method
  #broadcast(signal: Signal): void {
    const data = encodeSignal(signal);
    for (const ws of this.ctx.getWebSockets()) ws.send(data);
  }
}
```

### Enforcement

`func-style` is enforced by oxlint. Class method shorthand has no lint rule in this repo, so it is checked in review.
