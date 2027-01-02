# Contributing to bot-2ch

Thanks for helping. This file covers the setup, the rules every change follows, and how to get a pull request merged. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md), not in issues.

## Setup

Tool versions (Node, pnpm, quint, Java, gitleaks) are pinned in `mise.toml`.

```sh
mise trust               # let mise read mise.toml in a fresh clone
mise install
pnpm install            # also installs the husky hooks
cp apps/web/.dev.vars.example apps/web/.dev.vars
pnpm -F @bot-2ch/web exec cf d1 migrations apply 00000000-0000-4000-8000-000000000000 --local --dir src/db/migrations
pnpm -F @bot-2ch/web dev
```

If a tool is not on your `PATH`, run it through mise: `mise exec -- pnpm test`. Use pnpm, not npm, and do not change `pnpm-lock.yaml` unless the change is about dependencies.

`docs/superpowers/specs/2026-12-18-bot-2ch-design.md` is the design document. Read the parts you touch first. Project conventions live in `.claude/rules/` and are written for humans as much as for agents.

## The rules

### 1. State is a state machine

Anything with a lifecycle (a thread filling up, an attachment from upload to sweep, the Room Durable Object, the UI's live stream, scroll following) is modelled as:

- a discriminated union of states (no boolean flags or nullable fields standing in for a state),
- an exhaustive `transition(state, event)` that returns the next state,
- `fx(state)` that derives the effects to run from the state alone.

Drivers (a Durable Object handler, a React hook, a job) only restore the state, apply one transition and run `fx`. They hold no timers, counters or flags outside the automaton. Durable Object calls are retried by the runtime's automatic retries, never by a hand-written retry loop. See `.claude/rules/state-machines.md`.

### 2. Spec first

Before implementing or changing such a lifecycle, write or update its [quint](https://quint-lang.org) spec in `specs/`. The header comment of each spec lists its commands with the expected outcome:

```
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=safety --max-samples 10000 --max-steps 30   # holds
 *   mise exec -- quint run specs/room.qnt --main=threadBugRelay --invariant=seenWithinCommitted --max-samples 10000    # violated (bug instance)
```

`pnpm spec:run` (and CI) runs exactly these lines and fails when an outcome differs from its note. A bug instance must stay violated: it proves the invariant catches that bug. So must a witness, which shows that the run reaches a state. A counterexample from quint counts as a bug only once a vitest test reproduces it.

### 3. Test first

Write the failing test, make it pass, then refactor. Tests live next to the code (`foo.ts` and `foo.test.ts`). D1 batches and the Room DO are tested in workerd (`pnpm test:workers`); design-system components in Chromium (`pnpm -F @bot-2ch/ui test:browser`, after installing Chromium once with `pnpm -F @bot-2ch/ui exec playwright install chromium`).

### 4. Mutation testing

[mutator](https://github.com/mizchi/mutator) mutates the code you changed (the `include` list in `mutator.config.json`) and runs the tests. Every mutant in your diff must be killed:

```sh
pnpm mutate                     # = mutator --since origin/main
```

- Add a test for each survivor.
- If a mutant is truly equivalent, accept it with the reason you checked: `pnpm exec mutator accept <key> --reason "<why>"`. The reason is reviewed.
- Push with `pnpm ship` (`pnpm ship <branch>` for another remote branch). It runs the push gate and this gate first and connects to the remote after them; a plain `git push` holds the connection open while the hook checks, and GitHub may close it.
- The pre-push hook runs the gate. It skips itself while `origin/main` does not exist, refuses to run while a mutated source has uncommitted changes, and can be skipped on purpose with `MUTATOR_SKIP=1`. GitHub Actions run it on pull requests from forks.

### 5. No deployment-specific values

Never commit a host, account or resource id, Access AUD or team domain, admin principal or personal email. They go in the `BOT2CH_*` environment variables read by `apps/web/cloudflare.config.ts` (your shell or CI secrets) and in Worker secrets. `pnpm check:deployment-values` and gitleaks check this in CI. To also flag your own deployment's domains, set `BOT2CH_PRIVATE_HOSTS` (comma-separated, e.g. `example.com`) in your shell, in `apps/web/.env.deploy.local`, or as a repository secret for the Security workflow. Use placeholders such as `<your-host>` and the reserved `example.com` / `example.test` domains in docs and tests.

## Before you commit

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm spec:typecheck
pnpm test:workers               # when you touched D1 or the Durable Object
pnpm docs:tools                 # when you changed an MCP tool (after updating its tools-list snapshot)
```

The pre-commit hook runs gitleaks, the typecheck and lint-staged.

## Commits and pull requests

- Write commit subjects as `type(scope): what changed`, in the imperative, for example `fix(realtime): rate-limit WebSocket upgrades with their own binding`. Common types: `feat`, `fix`, `test`, `refactor`, `docs`, `ci`, `chore`.
- Keep one concern per commit. Split a mixed diff before committing.
- Explain why in the commit message or the pull request, not in code comments.
- Branch from an up-to-date `main`. Fill in the pull request template, including the spec and mutation results.
- Found a problem outside your change? Open an issue instead of fixing it in the same pull request.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
