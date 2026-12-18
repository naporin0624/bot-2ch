---
name: block-env-secrets
enabled: true
event: file
action: block
conditions:
  - field: file_path
    operator: regex_match
    pattern: (\.env|\.dev\.vars)
---

Writing to `.env` / `.dev.vars` files is blocked to prevent secret leakage.

Secrets are managed by the user: `wrangler secret put` for deployed Workers, `.dev.vars` edited manually for local dev. Ask the user to set the value; do not write it.
