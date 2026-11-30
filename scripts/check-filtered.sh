#!/usr/bin/env bash
set -euo pipefail
# Repository-quality gate for the global default pricelist + NDA work.
# Runs the full TypeScript check (tsc --noEmit) and full ESLint check (eslint .)
# using the direct binaries that are materialized in node_modules/.bin.
#
# The committed gate previously used `pnpm exec`, which cannot resolve the
# workspace in this environment: there is no pnpm-lock.yaml (only
# package-lock.json from npm), the pnpm content-addressable store does not
# contain the private @medveris/* workspace packages, and pnpm exec therefore
# attempts registry resolution that 404s for @medveris/* and stalls on
# @cloudflare/workerd download. The direct binaries avoid that resolution path
# and run the same full checks (full tsc --noEmit, full eslint . with the
# committed ESLint config and rules). This does not weaken the gate, remove
# packages, or exclude files; it only changes the launcher to one that works
# given the current workspace install state.
#
# Exits non-zero when TS or lint report a problem.

cd "$(git rev-parse --show-toplevel)"

TS_BIN="$(command -v node || command -v node)"
TS_OUT=$("$TS_BIN" node_modules/.bin/tsc --noEmit 2>&1 || true)
LINT_OUT=$("$TS_BIN" node_modules/.bin/eslint . 2>&1 || true)

PROBLEMS=0

if [[ -n "$TS_OUT" ]]; then
  echo "=== TypeScript (filtered) ==="
  echo "$TS_OUT" | sed -n '1,200p'
  PROBLEMS=$((PROBLEMS + 1))
fi

if [[ -n "$LINT_OUT" ]]; then
  echo "=== Lint (filtered) ==="
  echo "$LINT_OUT" | sed -n '1,200p'
  PROBLEMS=$((PROBLEMS + 1))
fi

if [[ $PROBLEMS -gt 0 ]]; then
  echo "REPO CHECK FAILED: TypeScript or lint reported problems."
  exit 1
fi

echo "REPO CHECK PASSED: TypeScript and lint clean for the checked modules."
exit 0

