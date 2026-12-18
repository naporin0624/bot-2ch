# Coding Rules

## Package Management

- Install modules: `pnpm add <package>` (root: `pnpm add -w <package>`)
- Install into a workspace package: `pnpm --filter <pkg> add <package>` (`<pkg>` = the `name` in that package's `package.json`)
- Uninstall modules: `pnpm remove <package>` / `pnpm --filter <pkg> remove <package>`

## TypeScript Configuration

- **DO NOT modify** `paths` in `tsconfig.json`, `tsconfig.base.json`, or any `tsconfig.*.json`
- If path changes are needed, use `AskUserQuestion` to discuss first

## Development Scripts

Root `package.json`:

| Command               | Description                                                                 |
| --------------------- | --------------------------------------------------------------------------- |
| `pnpm fmt`            | Format + autofix (`oxfmt --write .` then `oxlint --type-aware --fix .`)     |
| `pnpm lint`           | Check only (`oxfmt --check .` and `oxlint --type-aware .`)                  |
| `pnpm typecheck`      | `tsgo --noEmit` at the root, then `pnpm -r typecheck` in every package      |
| `pnpm test`           | Run all vitest projects once (root `vitest.config.ts` → `projects`)         |
| `pnpm test:watch`     | vitest in watch mode                                                        |
| `pnpm test:coverage`  | vitest with v8 coverage                                                     |
| `pnpm mutate`         | Mutation testing (`@mizchi/mutator --since origin/main`)                    |
| `pnpm spec:typecheck` | `quint typecheck` on every `specs/*.qnt`                                    |

- `pnpm mutate`: run it when you change `packages/domain` (or `apps/web/src/server/services`). It needs `origin/main` to exist.
- `pnpm spec:typecheck`: run it when you change `specs/*.qnt`.
- dev / build / deploy for `apps/web` (wrangler + vite) are added to this table once `apps/web` defines them. Until then, don't guess script names.

Git hooks (husky): pre-commit runs gitleaks, `pnpm typecheck` and `pnpm lint-staged`. pre-push runs the push gate (`pnpm gate`, `scripts/push-gate.ts`): only the steps the change since `origin/main` can break (lint, typecheck and related tests always; Workers, smoke, browser and quint runs when their paths change), then the mutation gate. GitHub Actions run only for pull requests from forks and by hand, so the push gate is the check for everything pushed from here. The exception is the Security workflow (gitleaks and the deployment-value check), which also runs on every push to main.

## After Implementation

**MUST run before completing any implementation task:**

```bash
pnpm lint && pnpm typecheck && pnpm test
```

- `pnpm lint`: Ensures code style and catches potential issues (type-aware oxlint)
- `pnpm typecheck`: Uses `tsgo` (`@typescript/native-preview`) for fast type checking
- `pnpm test`: All vitest projects

Do NOT use `npx tsc` or `pnpm tsc` directly. Always use `pnpm typecheck`.

## Promise Handling

Async handlers, `waitUntil`, Queue consumers, and Durable Object handlers: see [async-error-handling.md](./async-error-handling.md). React handler specifics (jsx-no-bind, `useCallback`): [react.md](./react.md#promise-handling-in-handlers).

## Tech Stack

- **Runtime**: Cloudflare Workers (one Worker: `apps/web`)
- **Web**: TanStack Start (React SSR) + TanStack Router, with TanStack Query for server data
- **API**: Hono (`createFactory<HonoEnv>`, services built per request from `env` and read with `c.get('services')`), `hono/client` for typed RPC
- **MCP**: Streamable HTTP, stateless, mounted on Hono
- **Realtime**: Durable Objects (WebSocket hibernation, signal + pull)
- **Data**: D1 + drizzle, R2 (attachments: images + files, long bodies), Vectorize + Workers AI, Queues
- **UI**: React 19 + PandaCSS + react-aria-components (`packages/ui`)
- **Errors**: neverthrow (`ResultAsync`)
- **Domain**: pure functions in `packages/domain` (mutation-testing target)
- **Tooling**: oxlint + oxfmt, tsgo, vitest, husky + lint-staged, `@mizchi/mutator`, quint (`specs/`)
