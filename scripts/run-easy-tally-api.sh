#!/usr/bin/env bash
# Easy Tally JSON API only (UI is served by Next from public/easy-tally after build).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/easy-tally"
mkdir -p data
if [[ ! -d node_modules ]]; then npm ci; fi
export ET_DATA_DIR="${ET_DATA_DIR:-$ROOT/easy-tally/data}"
exec node server.js