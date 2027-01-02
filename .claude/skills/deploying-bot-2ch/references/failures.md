# Deploy failures and their cause

| Symptom | Cause | Fix |
| --- | --- | --- |
| `deploy plan: BOT2CH_CF_PROFILE is not set` | The env file was not loaded in this shell | Load it (step 2) in the same command |
| `deploy plan: cf workers … failed` | The reason is cf's own message printed below it: a wrong account or profile, an expired login, or the network | Fix that and plan again. Don't deploy without a plan |
| `This Worker does not exist yet` / `required secrets have not been set` | Deploying to the wrong account (the `default` profile may belong to another account), or the env file was not loaded | Load the env file and pass `--profile "${BOT2CH_CF_PROFILE:?}"`. Do **not** pass `--secrets-file`: the Worker exists, and a new `TRIP_PEPPER` would change every trip |
| `Local patches are not applied` from the build | `pnpm install` left a patch of `patches/` out | `pnpm install --frozen-lockfile --force`, then build again |
| `More than one account available` | `CLOUDFLARE_ACCOUNT_ID` is not set | Load the env file |
| `bot-2ch` missing from `cf workers scripts search` | Wrong account, or the result is paged | Load the env file (it sets the account), then search again. Don't conclude "not deployed" from one page |
| The deployed site has no domain, or a placeholder D1 | Built without `BOT2CH_*`: `BOT2CH_D1_ID` falls back to the local placeholder | Load the env file and deploy again |
| The deployed site skips Access | A development build was deployed with `--prebuilt` | Never `--prebuilt` after `pnpm smoke` or `pnpm build --mode development`. Plain `cf deploy` builds for production |
| The share host redirects to `cloudflareaccess.com`, or a public link shows the Access login | The Access application covers the share host (wildcard) | Narrow the application to the main host. Never fix it by bypassing Access for the main host |
| 外部に公開 is missing, or `/api/threads/:id/share` answers 503 `SHARE_UNAVAILABLE` | Built without `BOT2CH_SHARE_DOMAIN` | Have the user add it to the env file, load it, deploy again |
