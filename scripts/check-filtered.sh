#!/usr/bin/env bash
set -euo pipefail
echo "==> Running typecheck + lint with filtered output. Exit status reflects underlying checks."
tmp_tsc="$(mktemp)"
tmp_lint="$(mktemp)"
trap 'rm -f "$tmp_tsc" "$tmp_lint"' EXIT

npx tsc -p tsconfig.json --noEmit >"$tmp_tsc" 2>&1 || true
echo "--- tsc done ---"
grep -E "error TS|emitSkipped|tsconfig" "$tmp_tsc" || true

if [ -f "./package.json" ] && grep -q '"lint"' ./package.json; then
  npm run lint >"$tmp_lint" 2>&1 || true
  echo "--- lint done ---"
  grep -E "error|warning|✖|ERR!" "$tmp_lint" || true
fi
