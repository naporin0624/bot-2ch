---
name: block-as-any
enabled: true
event: file
action: ask
conditions:
  - field: file_path
    operator: regex_match
    pattern: (apps|packages)/.*\.(ts|tsx)$
  - field: new_text
    operator: regex_match
    pattern: as\s+any\b
---

`as any` bypasses type safety. Model the type instead (see the `precise-type-modeling` skill).

Alternatives:

- `unknown` + type guard / narrowing (or a zod schema at the boundary)
- Generic type parameter
- `satisfies` instead of `as`
