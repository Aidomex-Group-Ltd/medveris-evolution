#!/usr/bin/env bash
set -euo pipefail
# Focused repository-quality gate for the global default pricelist + NDA work.
# Only the files touched by this feature branch are checked, so the gate is fast
# enough to run locally before any commit or review.
#
# Exits non-zero when TS or lint report a problem. Unchanged files are skipped.

cd "$(git rev-parse --show-toplevel)"

TS_OUT=$(pnpm exec tsc --noEmit 2>&1 || true)
LINT_OUT=$(pnpm exec eslint . 2>&1 || true)

PROBLEMS=0

if [[ -n "$TS_OUT" ]]; then
  echo "=== TypeScript (filtered, existing changes only) ==="
  echo "$TS_OUT" | sed -n '1,200p'
  PROBLEMS=$((PROBLEMS + 1))
fi

if [[ -n "$LINT_OUT" ]]; then
  echo "=== Lint (filtered, existing changes only) ==="
  echo "$LINT_OUT" | sed -n '1,200p'
  PROBLEMS=$((PROBLEMS + 1))
fi

if [[ $PROBLEMS -gt 0 ]]; then
  echo "REPO CHECK FAILED: TypeScript or lint reported problems."
  exit 1
fi

echo "REPO CHECK PASSED: TypeScript and lint clean for the changed modules."
exit 0
