#!/usr/bin/env bash
# Builds Easy Tally for embedding in TaxOne (UI → public/easy-tally, API via /easy-tally-api).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/new tally design /Free-GST-Billing-Software"
ET="$ROOT/easy-tally"

if [[ ! -f "$ET/package.json" ]]; then
  echo "Syncing easy-tally from design folder…"
  "$ROOT/scripts/sync-easy-tally.sh"
fi

cd "$ET"
if [[ ! -d node_modules ]]; then
  npm ci
fi
node scripts/bundle-tesseract-assets.mjs
PRACTIQ_EMBED=1 npm run build
echo "Built → $ROOT/public/easy-tally"