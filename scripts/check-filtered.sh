#!/usr/bin/env bash
set -euo pipefail
echo "==> Running typecheck + lint with filtered output. Exit status reflects underlying checks."
tmp_tsc="$(mktemp)"
tmp_lint="$(mktemp)"
trap 'rm -f "$tmp_tsc" "$tmp_lint"' EXIT

tsc_ret=0
npx tsc -p tsconfig.json --noEmit >"$tmp_tsc" 2>&1 || tsc_ret=$?
echo "--- tsc done (exit $tsc_ret) ---"
grep -E "error TS|emitSkipped|tsconfig" "$tmp_tsc" || true

if [ -f "./package.json" ] && grep -q '"lint"' ./package.json; then
  lint_ret=0
  npm run lint >"$tmp_lint" 2>&1 || lint_ret=$?
  echo "--- lint done (exit $lint_ret) ---"
  grep -E "error|warning|✖|ERR!" "$tmp_lint" || true
fi

if [ "$tsc_ret" -ne 0 ] || [ "${lint_ret:-0}" -ne 0 ]; then
  echo "==> typecheck or lint reported problems (see filtered output above)."
  exit 1
fi
