#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/new tally design /Free-GST-Billing-Software"
DST="$ROOT/easy-tally"
rsync -a --delete --exclude node_modules --exclude dist --exclude 'data/backups' --exclude '.git' "$SRC/" "$DST/"
# Re-apply TaxOne integration patches (rsync would wipe store.js if copied from design)
if grep -q "easy-tally-api" "$DST/src/store.js" 2>/dev/null; then
  :
else
  sed -i '' "s|const API = '/api';|const API = '/easy-tally-api';|" "$DST/src/store.js" 2>/dev/null || \
    sed -i "s|const API = '/api';|const API = '/easy-tally-api';|" "$DST/src/store.js"
fi
echo "Synced easy-tally ($(wc -l < "$DST/package.json") package.json)"