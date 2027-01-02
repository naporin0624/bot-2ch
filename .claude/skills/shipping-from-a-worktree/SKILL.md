---
name: shipping-from-a-worktree
description: Use when taking a bot-2ch change from a fresh git worktree to main — creating the worktree, pushing through the push gate, cleaning up — or when a push fails with "mise ERROR error parsing config file", "spawnSync quint ENOENT", "sign_and_send_pubkey: signing failed … communication with agent failed", a type-aware lint error about `any` in packages/ui, "the push sends a commit other than HEAD", "Connection to github.com closed by remote host", or when `git push origin --delete` is stopped by the pre-push hook.
---

# Shipping from a worktree

Every change goes to `main` from its own worktree under `.worktrees/`, through the pre-push hook. There is no CI on pushes to `main` (GitHub Actions run for pull requests from forks and by hand; only the Security workflow also runs on pushes), so the hook is the check. Deploying is a separate step: `deploying-bot-2ch`.

## 1. Start the worktree

```sh
cd <repo root>
git fetch origin
git worktree add .worktrees/<name> -b <type>/<name> origin/main
cd .worktrees/<name>
pnpm install --frozen-lockfile --prefer-offline
mise trust
pnpm -s check:patches
```

- Always branch from `origin/main`, not the main checkout's local `main`: other sessions push to `main` all day and the local copy is often stale.
- Run every later command from inside the worktree. A `cd` to the repo root, or a shell whose working directory was reset, puts edits and commits in the main checkout instead (it happened: a fix landed on the main checkout's `main`).
- `pnpm install` can leave a patch of `patches/` out without a word. When `check:patches` names a package, run `pnpm install --frozen-lockfile --force` (without `--force` pnpm finds nothing to do). The push gate and every build stop on it too.
- A fresh worktree has no `packages/ui/dist` and no `styled-system/`. `pnpm typecheck` builds them (`ui:ensure`, `panda codegen`), so run it once before anything that reads them.

## 2. Push through the gate

```sh
mise exec -- pnpm ship         # this branch, for a pull request
mise exec -- pnpm ship main    # straight to main; fast-forward only, never --force
```

`pnpm ship` (`scripts/ship.ts`) waits for a ship from another worktree of this clone, fetches, runs the gates, and only then connects and pushes. It stops before the gates when there are uncommitted changes, when `origin/main` is not merged in, or when the remote branch has commits you lack. Leave the worktree alone while it runs: it pushes nothing when HEAD, the branch or a file changed meanwhile, or when the command was killed. Run it in the foreground or as a tool's background task, not with `&` from a shell that ends first: that looks like a kill. A plain `git push` still works and runs the same gates in the hook, but it keeps the connection to GitHub open meanwhile, and GitHub closes an idle one after about six minutes.

The gates are `scripts/push-gate.ts` and then the mutation gate (`scripts/pre-push-mutate.ts`):

- The push gate picks steps from the paths changed since `origin/main` (`scripts/lib/push-gate.ts`): the check that local patches are applied, typecheck, lint, related tests (`vitest --changed`) and the deployment-value check every time; Workers tests, the smoke test, browser tests, the quint runs and the tool reference check only when their paths change. quint runs the changed specs and the ones that import them, not all of `specs/`.
- It refuses a push of any commit other than HEAD (it checks the working tree). Check the commit out and push from there.
- The mutation gate fails on any surviving mutant in the change. Add a test, or accept an equivalent mutant with `pnpm exec mutator accept <key> --reason "<why>"`.
- `GATE_SKIP=1` skips the push gate and `MUTATOR_SKIP=1` skips the mutation gate. Use them only when the user agrees; they are not a way around a red step.

## Failures and their cause

| Symptom | Cause | Fix |
| --- | --- | --- |
| `mise ERROR error parsing config file: …/.worktrees/<name>/mise.toml` | The new worktree's `mise.toml` is not trusted | `mise trust` in the worktree, then push again |
| `spawnSync quint ENOENT` in the spec step | quint is installed by mise and is not on the hook's PATH | Push with `mise exec -- pnpm ship` (the gate also runs the spec step through `mise exec` when mise is on PATH) |
| `sign_and_send_pubkey: signing failed … communication with agent failed`, and the push or `git ls-remote` hangs or ends without `->` | The SSH agent (1Password) is locked or slow | Check the SSH login to GitHub (`ssh -T` as the `git` user to `github.com`). If it fails, ask the user to unlock the agent, then push again. Confirm with `git fetch origin && git log -1 origin/main` that the commit really reached `main` |
| `Connection to github.com closed by remote host`, then the push fails although every check passed | A plain `git push` held the connection open through the checks | Push with `pnpm ship` |
| `ship: waiting for the ship from another worktree` | Another worktree of this clone is shipping | Leave it; it goes on by itself |
| `Local patches are not applied`, from the gate or a build | `pnpm install` left a patch of `patches/` out | `pnpm install --frozen-lockfile --force`, then push again |
| Type-aware lint fails on `any` in `packages/ui/src/*.test.ts` | `packages/ui/dist` did not exist yet in the fresh worktree | Run `pnpm typecheck` once (the gate now runs typecheck before lint) |
| `push gate: the push sends a commit other than HEAD` | Pushing a ref you have not checked out | `git switch` / `git checkout` it in a worktree and push from there |
| A browser test times out once, then passes | The machine is busy | Run it once more; if it fails twice, note it and file an issue instead of looping |
| `git push origin --delete <branch>` fails in the hook | The pre-push hook runs the gate for the main checkout too, whose dependencies may be stale | Delete the remote branch with `gh api -X DELETE repos/naporin0624/bot-2ch/git/refs/heads/<branch>` |

## 3. After the push

1. Confirm: `git fetch origin && git log --oneline -1 origin/main` shows your commit.
2. If the user wants it live, follow `deploying-bot-2ch` (it finds the commits that are not live yet and checks pending D1 migrations first).
3. Clean up in the same session (`.claude/rules/git-workflow.md`):

   ```sh
   cd <repo root>
   git worktree remove .worktrees/<name>
   git branch -D <type>/<name>        # -D after a rebase, since the local sha differs from main's history
   gh api -X DELETE repos/naporin0624/bot-2ch/git/refs/heads/<type>/<name>   # only if it was pushed
   git fetch --prune origin
   git pull --ff-only origin main     # keep the main checkout's main current
   ```

Remove a worktree only after its commit is on `origin/main` (or pushed elsewhere). A removed worktree with an unpushed commit can be recovered from the commit sha (`git worktree add .worktrees/<name> -b <branch> <sha>`), but only while you still have the sha.
