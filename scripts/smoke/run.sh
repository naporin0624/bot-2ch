#!/usr/bin/env bash
# Local end-to-end smoke: builds apps/web in development mode (ENVIRONMENT=development, so Access is bypassed with a
# fixed principal), applies the D1 migrations to a throwaway local state, serves the build with `vite preview`
# (local D1 / R2 / DO, no Cloudflare account needed) and runs smoke.ts.
#   pnpm smoke [port]     (default port 8787)
# The state lives in apps/web/.cloudflare/smoke and is wiped on every run.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WEB="$ROOT/apps/web"
PORT="${1:-8787}"
STATE="$WEB/.cloudflare/smoke"
LOG="$WEB/.cloudflare/smoke.log"
OUTPUT="$WEB/.cloudflare/output"

# Deployment values from the caller's shell would change the local D1 id and the bindings; the smoke uses the generic
# config. The pepper is a throwaway value for local trips only (a developer's .dev.vars takes precedence over it).
unset BOT2CH_D1_ID BOT2CH_FILES_BUCKET BOT2CH_BODIES_BUCKET BOT2CH_DOMAINS BOT2CH_ADMIN_PRINCIPALS BOT2CH_R2_ACCOUNT_ID CLOUDFLARE_ACCOUNT_ID
export BOT2CH_STATE_DIR="$STATE" TRIP_PEPPER="${TRIP_PEPPER:-local-smoke-pepper}"

# The development build bypasses Access, so it must never be left behind for a `cf deploy --prebuilt`.
trap 'rm -rf "$OUTPUT"' EXIT

cd "$WEB"
pnpm build --mode development >/dev/null
rm -rf "$STATE"
D1_ID="$(pnpm exec tsx -e "import { LOCAL_D1_ID } from './src/config/deployment.ts'; console.log(LOCAL_D1_ID)")"
pnpm exec cf d1 migrations apply "$D1_ID" --local --persist-to "$STATE" --dir src/db/migrations >/dev/null

pnpm exec vite preview --port "$PORT" --strictPort --host 127.0.0.1 >"$LOG" 2>&1 &
PREVIEW=$!
trap 'kill "$PREVIEW" 2>/dev/null || true; rm -rf "$OUTPUT"' EXIT

for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/boards" 2>/dev/null && break
  sleep 0.5
done

cd "$ROOT"
pnpm exec tsx scripts/smoke/smoke.ts "http://127.0.0.1:$PORT"
