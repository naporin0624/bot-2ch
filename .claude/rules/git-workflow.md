# Git Workflow

The repo has no remote and no commits yet. The "pull main first" rules below apply once `origin` exists.

For commits, use the `smart-commit` skill when a diff spans several concerns.

## Always Pull Main Before Branching

When starting a new feature or fix, **always pull the latest `main`** before creating a branch or worktree.

```bash
git fetch origin main
git checkout main
git pull --ff-only origin main

# Then branch from up-to-date main
git switch -c feat/my-feature
# or
git worktree add .worktrees/my-feature -b feat/my-feature main
```

### Why

- Main moves fast. Branching from a stale local `main` produces conflicts the moment the PR hits GitHub.
- Worktrees inherit the reference commit at creation time — branching from stale `main` cannot be "refreshed" without an explicit rebase/merge.
- `pnpm mutate` runs `--since origin/main`, so a stale `origin/main` also widens the mutation run.

### When This Rule Applies

| Situation                                    | Required                                                 |
| -------------------------------------------- | -------------------------------------------------------- |
| `git switch -c <new-branch>`                 | `git pull origin main` first                             |
| `git worktree add .worktrees/<name> -b <br>` | `git fetch origin main` first; branch from `origin/main` |
| Starting work on an existing feature branch  | `git fetch && git rebase origin/main` (before first push) |

### If Conflicts Appear Mid-PR

```bash
git fetch origin main
git merge origin/main       # or: git rebase origin/main (only before the first push)
# resolve conflicts, then push
```

Merge is safer when the branch is already pushed (preserves PR review history). Rebase is fine before the first push.

## Clean Up When a Branch Is Done

Once a branch is merged into `main` (and deployed, if it was meant to be), delete everything it used, in the same session:

```bash
git worktree remove .worktrees/<name>      # the worktree directory
git branch -d <branch>                     # the local branch (-d refuses an unmerged one)
git push origin --delete <branch>          # the remote branch
git fetch --prune origin                   # drop stale origin/* refs
```

- Delete only what is merged: `git branch -r --merged origin/main`. A worktree another session is still using is not done, even if its branch looks idle. Ask that session (`ListAgents` → `SendMessage`) when unsure.
- Don't leave a finished worktree or remote branch "for later". Nothing else cleans them up.
