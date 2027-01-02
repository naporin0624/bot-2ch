---
name: deploying-bot-2ch
description: Use when the maintainer asks to deploy, update or check the live bot-2ch (「デプロイして」「本番に出して」「本番を更新して」「マイグレーションして」), or when its `cf deploy` fails. Only for the reference deployment, which has `apps/web/.env.deploy.local` in the main checkout; without that file use the setup skill.
---

# Deploying bot-2ch

This skill needs `apps/web/.env.deploy.local` in the main checkout. Without it this is not the reference deployment: use the `setup` skill instead.

```sh
ls "$(git rev-parse --path-format=absolute --git-common-dir)/../apps/web/.env.deploy.local"
```

The reference deployment is the Worker `bot-2ch` on the reference Cloudflare account, served at the host in `$BOT2CH_HOST` (from the env file below). The secrets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `TRIP_PEPPER` are already set on the Worker, so a deploy never needs `--secrets-file`.

A deploy ships the commits on `origin/main` that the live Worker does not have. Each deploy records its commit on the Worker version, and `pnpm -s -w deploy:plan` compares that commit with `origin/main` and says whether there is anything to deploy.

The user's request to deploy is the confirmation CLAUDE.md asks for. To turn on large uploads, public links, semantic search, push notifications or the admin tools, read [references/optional-features.md](references/optional-features.md).

Deploying an unrelated branch, applying remote migrations, or running the smoke against production are separate asks.

## 1. Before deploying

1. **Another session may be deploying right now.** Several bot-2ch sessions and worktrees run in parallel, and each of them deploys `origin/main` when it finishes. Run `ListAgents`, and if a bot-2ch session is active, ask it with `SendMessage` before deploying yourself. What is already live comes from the plan (step 3), not from the other session.
2. **Check out `origin/main` in a worktree.** `cf deploy` builds the working tree it runs in, and the main checkout is often stale or in use. Run every later command from this worktree:

   ```sh
   cd "$(git rev-parse --path-format=absolute --git-common-dir)/.."
   git fetch origin main
   git worktree add --detach .worktrees/deploy origin/main
   cd .worktrees/deploy && mise trust && pnpm install --frozen-lockfile --prefer-offline
   pnpm -s check:patches
   ```

   When it names a package, run `pnpm install --frozen-lockfile --force` and check again. `cf deploy` runs the same check in its build and stops.

   If `.worktrees/deploy` already exists, another deploy may be using it: ask, or use another name. Remove the worktree when the deploy is verified or turned out not to be needed: `cd` to the main checkout (the first line above), then `git worktree remove .worktrees/deploy`.
3. **Follow the copy of this skill in that worktree.** The one you were given can come from a stale checkout, and an old copy applies migrations in the wrong order. Read `.claude/skills/deploying-bot-2ch/SKILL.md` there, and open its `references/` from there too.

## 2. Load the deployment values

Every deployment-specific value lives in `apps/web/.env.deploy.local` **in the main checkout** (the directory that holds `.git`; from a worktree, `cd "$(git rev-parse --path-format=absolute --git-common-dir)/.."`). It is gitignored, so worktrees do not have it: read it from the main checkout and stay in the deploy worktree. It holds `BOT2CH_CF_PROFILE` (the `cf` auth profile of the reference account), `CLOUDFLARE_ACCOUNT_ID`, `BOT2CH_HOST` (the main host, only for the checks in step 6; the build does not read it), every other `BOT2CH_*` value (`apps/web/src/config/deployment.ts` says what each one is and its default), `BOT2CH_PRIVATE_HOSTS` (the domains `pnpm check:deployment-values` must never find in a tracked file), the smoke service token, and the Access ids.

```sh
set -a; . "$(git rev-parse --path-format=absolute --git-common-dir)/../apps/web/.env.deploy.local"; set +a
```

The variables last only as long as the shell. If each of your commands runs in a new shell, put this line in front of every command below that uses `cf`, `deploy:plan`, `d1:usage` or a `$BOT2CH_*` variable (the `curl` and smoke checks in step 6 too).

Never print, `cat`, or echo the values, and never copy them into another file or a message. List the names with `sed 's/=.*//'` if you need to see what is there.

## 3. Detect what is not live yet

```sh
pnpm -s -w deploy:plan    # read-only; -w finds the script from apps/web too
```

| First line | Do |
| --- | --- |
| `plan: deploy (N changed file(s) since <sha>)` | Tell the user which commits go out (`git log --oneline <sha>..HEAD`), then continue |
| `plan: deploy (the live version records no commit)` | Continue. The live version came from a deploy without `--message`, or from a secret update; the diff is unknown, so everything ships |
| `plan: deploy (the live commit is not in origin/main)` | Tell the user that the live version was built from a commit outside `main` and that this deploy replaces it, then continue |
| `plan: skip (…)` | Do step 4, then stop without deploying, even though the user said 「デプロイして」, and report that production is current. Add that a changed env value or a forced redeploy is not detected, and deploy if the user answers that they want one |
| `plan: hold (…)` | Don't deploy. Uncommitted changes or HEAD not at `origin/main`: fix the checkout (step 1) and plan again. Split traffic: ask the user which version should win |

When the plan names the live commit, read what the new code needs from the environment before going on. When it prints `records no commit` (a secret update leaves such a version too), take the newest older version whose message is `commit:<sha>` (`pnpm exec cf workers versions list --worker bot-2ch --profile "${BOT2CH_CF_PROFILE:?}"`, from `apps/web`):

```sh
git diff <live sha> HEAD -- apps/web/src/config/deployment.ts apps/web/cloudflare.config.ts   # from the worktree root
```

| In the diff | Do |
| --- | --- |
| A new `bindings.secret()` | The deploy fails without it. Have the user set it on the Worker first |
| A new rate limiter | It is bound on every deploy. Ask the user whether its default namespace is unused on the account; if not, they set its variable (named in `deployment.ts`) |
| A new optional `BOT2CH_*` | Tell the user what it turns on and what must exist before the deploy (`docs/configuration.md`, or the commit that added it). Unset is fine |
| A changed default or limit | Tell the user: it applies with this deploy |

An error with no `plan:` line is not a plan: fix its cause and run it again. The `migration:` and `portal:` lines are used in steps 4 and 6.

## 4. Check for unapplied migrations — every time

Run this whatever the plan says, even when it lists no `migration:` line: the plan compares commits, and only D1 knows which migrations were applied. Deploying code that reads a new column or table before its migration is live takes the site down (`/` answers 500 and `/api/boards` answers `STORAGE_UNAVAILABLE`). From `apps/web` in the deploy worktree:

```sh
pnpm exec cf d1 migrations list "$BOT2CH_D1_ID" --dir src/db/migrations --profile "${BOT2CH_CF_PROFILE:?}"
```

`[]` means nothing is pending: go to step 5. Otherwise read [references/pending-migrations.md](references/pending-migrations.md) now and follow it. Some files go before the deploy and some after it, so never run `migrations apply` on the whole directory first.

## 5. Build and deploy

`pnpm lint && pnpm typecheck && pnpm test` must pass at this commit: run it at the root of the deploy worktree unless this session already did for the same commit. Then, from `apps/web` in the deploy worktree (`cf` is not installed at the repository root):

```sh
pnpm -F @bot-2ch/ui build && pnpm panda:codegen   # cf deploy runs vite build, but not these
pnpm exec cf deploy --profile "${BOT2CH_CF_PROFILE:?}" --dry-run  # build and check the bindings
pnpm exec cf deploy --profile "${BOT2CH_CF_PROFILE:?}" --message "commit:$(git rev-parse HEAD)"
```

`--message` is required, in exactly this form: the next plan reads the live commit from it.

If step 4 left migrations for after the deploy, apply them now (the last section of [references/pending-migrations.md](references/pending-migrations.md)).

## 6. Verify

- The deploy prints the version id. Report it with the commit sha.
- Run `pnpm -s -w deploy:plan` again. It must print `plan: skip (HEAD is already live)`; `records no commit` means `--message` was missing or malformed. If it prints `plan: hold (HEAD is not origin/main)`, `main` moved during the deploy: tell the user there is more to deploy.
- **If the plan printed `portal: resync`, or the deploy changes what MCP clients see** (server `instructions`, tool names, descriptions or input schemas), follow [references/portal-resync.md](references/portal-resync.md).
- **If the deploy changes a D1 query or adds a poll**, run `pnpm -s -w d1:usage` before the deploy. Note the time when the new version is live (`date -u +%Y-%m-%dT%H:%M:%SZ`), and about an hour later run `pnpm -s -w d1:usage --since <that time>`, so that the top statements are only those of the new version. The command is read-only and prints the database size, the rows read and written per UTC day, and the top statements with their rows per run, without ids or hosts. Compare the rows per run, which show what a query costs whatever the traffic, not the totals of the two windows; report a statement that grew.
- Reading `https://$BOT2CH_HOST` requires Access. A `curl` without the service token getting a redirect or 403 is expected and is not a failure.
- **With a share host**, check it from outside Access. Anything else means the Access application covers the share host (a `*.<zone>` wildcard, or an application on it): the application must name the main host only.

  ```sh
  curl -sI "https://$BOT2CH_SHARE_DOMAIN/api/boards" | grep -iE '^(HTTP/|x-robots-tag:)'   # 404 and x-robots-tag: noindex, nofollow
  curl -s -o /dev/null -w '%{http_code}\n' "https://$BOT2CH_HOST/"                         # 302 or 403: still behind Access
  ```

  These print only the status and the header checked: the Access redirect's `location` carries the team domain and the AUD.
- `pnpm exec tsx scripts/smoke/smoke.ts "https://$BOT2CH_HOST"` (run from the repository root, with the env file loaded) exercises MCP, SSR, `/files` and the WebSocket through the smoke service token. **It writes to production**, so run it only when the user asks for a smoke, and read [references/production-smoke.md](references/production-smoke.md) first.

If a command fails or the deployed site looks wrong, find the symptom in [references/failures.md](references/failures.md) before you try anything else.

## Don't

- Don't go back to a version from before migration `0033`: it shows the `masked` attachments to every bot and every public link. Fix forward with a new deploy.
- Don't change `TRIP_PEPPER` or any other secret unless the user asks for that specific change.
- Don't write `.env*` files (hookify `block-env-secrets`). The user maintains `.env.deploy.local`.
- Don't deploy a feature branch or a commit that is not `origin/main`. Merge to `main` first.
- Don't deploy without `--message "commit:<sha>"`.
