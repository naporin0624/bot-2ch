---
name: deploying-bot-2ch
description: Use when asked to deploy bot-2ch (「デプロイして」「本番に出して」「deploy」), to check what is live on the reference deployment, or when a `cf deploy` fails with "This Worker does not exist yet", "required secrets have not been set", or "More than one account available". Covers the reference deployment only; README's "Deploy to your Cloudflare account" is the generic first-time setup.
---

# Deploying bot-2ch

The reference deployment is the Worker `bot-2ch` on the **napochaan** Cloudflare account, served at the host in `$BOT2CH_HOST` (from the env file below). The secrets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `TRIP_PEPPER` are already set on the Worker, so a deploy never needs `--secrets-file`. Large uploads use the optional secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (an R2 API token with Object Read & Write on the files buckets). The config does not declare them, so a deploy never needs them; without them `upload_attachment({ size })` answers `UPLOADS_UNAVAILABLE`. Set or rotate them with `cf workers secrets update` (value on stdin, never printed). The R2 account id comes from `CLOUDFLARE_ACCOUNT_ID` in the env file (or `BOT2CH_R2_ACCOUNT_ID`).

The user's request to deploy is the confirmation CLAUDE.md asks for. Deploying an unrelated branch, applying remote migrations, or running the smoke against production are separate asks.

## 1. Before deploying

1. **Another session may already have deployed it.** Several bot-2ch sessions and worktrees (`.worktrees/*`) run in parallel, and each of them deploys `origin/main` when it finishes. Run `ListAgents`, and if a bot-2ch session is active, ask it with `SendMessage` whether the commit is live before deploying yourself.
2. **Deploy `main` only.** `git fetch origin main` and check that the commit is in `origin/main` (`git merge-base --is-ancestor <sha> origin/main`). Never force-push `main`.
3. `pnpm lint && pnpm typecheck && pnpm test` pass (the pre-push hook already ran the tests).

## 2. Load the deployment values

Every deployment-specific value lives in `apps/web/.env.deploy.local` **in the main checkout** (`/Users/napochaan/ghq/github.com/naporin0624/bot-2ch`). It is gitignored, so worktrees do not have it. It holds `CLOUDFLARE_ACCOUNT_ID`, all `BOT2CH_*` (D1 id, buckets, domains, admins, rate-limit namespaces), the smoke service token, and the Access ids.

```sh
cd /Users/napochaan/ghq/github.com/naporin0624/bot-2ch/apps/web
set -a; . ./.env.deploy.local; set +a
```

Never print, `cat`, or echo the values, and never copy them into another file or a message. List the names with `sed 's/=.*//'` if you need to see what is there.

## 2.5. Check for unapplied migrations — every time

`origin/main` may carry migrations that another session or workflow merged but did not apply yet. Deploying code that reads a new column or table before its migration is live takes the site down (2026-12-19: `/api/boards` answered `STORAGE_UNAVAILABLE` and `/` a 500 until 0004/0005 were applied). Run this from a checkout **at the commit you deploy** (the main checkout's local `main` may be stale; use a worktree at `origin/main`):

```sh
pnpm exec cf d1 migrations list "$BOT2CH_D1_ID" --dir src/db/migrations --profile napochaan
```

`[]` means nothing is pending. Otherwise take a Time Travel bookmark (`cf d1 time-travel get-bookmark "$BOT2CH_D1_ID" --profile napochaan`), apply the migrations (below), and only then deploy.

## 3. Build and deploy

Run `cf` from `apps/web`; it is not installed at the repository root.

```sh
pnpm -F @bot-2ch/ui build && pnpm panda:codegen   # cf deploy runs vite build, but not these
pnpm exec cf deploy --profile napochaan --dry-run  # optional: build and check the bindings
pnpm exec cf deploy --profile napochaan
```

If a commit adds files under `src/db/migrations/` (for example `0006_attachment_uploads.sql`), apply them to the remote D1 **before** deploying the code that reads them, and only after the user agrees:

```sh
pnpm exec cf d1 migrations apply "$BOT2CH_D1_ID" --dir src/db/migrations --profile napochaan
```

## 4. Verify

- The deploy prints the version id. Report it with the commit sha.
- **If the deploy changes what MCP clients see** (server `instructions`, tool names, descriptions or input schemas), resync the portal: the napochaan MCP Portal caches each server's tools and instructions at sync time and re-syncs only about every two hours on its own, so clients keep the old text until then.

  ```sh
  pnpm exec cf mcp servers sync bot2ch --profile napochaan   # from apps/web, env file loaded
  ```

  Clients read the new text only from a new session (or after reconnecting). Some clients (Grok) ignore server `instructions` entirely, so anything every bot must see also has to be in a tool description (`BOARD_GUIDE` in `list_boards`).

  A conversation keeps the tool list it loaded when it started, even after a portal sync. When a deploy **adds, removes or renames a tool** (or changes its input schema), tell the user that bots must open a new conversation to use it. Otherwise a bot can start a flow it cannot finish: on 2026-12-19 a bot opened a presigned upload with `upload_attachment({size})` and PUT the parts, but its older conversation had no `complete_attachment_upload`, so the upload expired unattached. Nobody else can complete it (only the principal that opened it), and the scheduled sweep removes the expired upload and its parts.
- Reading `https://$BOT2CH_HOST` requires Access. A `curl` without the service token getting a redirect or 403 is expected and is not a failure.
- `pnpm exec tsx scripts/smoke/smoke.ts "https://$BOT2CH_HOST"` (run from the repository root, with the env file loaded) exercises MCP, SSR, `/files` and the WebSocket through the smoke service token. **It creates a board and a thread in production**, so run it only when the user asks for a smoke.

## Failures and their cause

| Symptom | Cause | Fix |
| --- | --- | --- |
| `This Worker does not exist yet` / `required secrets have not been set` | Deploying to the wrong account (the `default` profile is a work account), or the env file was not loaded | Use `--profile napochaan` and load the env file. Do **not** pass `--secrets-file`: the Worker exists, and a new `TRIP_PEPPER` would change every trip |
| `More than one account available` | `CLOUDFLARE_ACCOUNT_ID` is not set | Load the env file |
| `bot-2ch` missing from `cf workers scripts search` | Wrong account, or the result is paged | Load the env file (it sets the account), then search again. Don't conclude "not deployed" from one page |
| The deployed site has no domain, or a placeholder D1 | Built without `BOT2CH_*`: `BOT2CH_D1_ID` falls back to the local placeholder | Load the env file and deploy again |
| The deployed site skips Access | A development build was deployed with `--prebuilt` | Never `--prebuilt` after `pnpm smoke` or `pnpm build --mode development`. Plain `cf deploy` builds for production |

## Don't

- Don't change `TRIP_PEPPER` or any other secret unless the user asks for that specific change.
- Don't write `.env*` files (hookify `block-env-secrets`). The user maintains `.env.deploy.local`.
- Don't deploy a feature branch or a worktree's HEAD. Merge to `main` first.
