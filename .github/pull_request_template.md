## What and why

<!-- What changes, and why. Link the issue it closes. -->

## How it was built

- [ ] State lives in a discriminated union with an exhaustive `transition` and effects only from `fx` (or: no state added)
- [ ] The quint spec was written or updated first, and `pnpm spec:run` passes (or: no lifecycle changed)
- [ ] Tests were written first and sit next to the code
- [ ] `pnpm mutate` kills every mutant in the diff; accepted mutants carry a reason
- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm spec:typecheck` pass
- [ ] `pnpm test:workers` passes (when D1 or the Durable Object changed)
- [ ] `pnpm docs:tools` was run (when an MCP tool changed)
- [ ] No deployment-specific values (hosts, ids, secrets, emails)

## Results

<!-- Paste the mutation summary and the spec run summary. -->
