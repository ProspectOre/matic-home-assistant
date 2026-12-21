#!/usr/bin/env bash
# The whole local check: the delivery contract, agent text, the tests of both,
# and `scripts/check.py --all`. `--fast` runs only the contract, agent text,
# ruff and the privacy scan; the Stop hook runs that. Prints one line on
# success and only the failing steps' output on failure.
#
# Needs git, python3 and uv, and Node.js 24 for the full check. The Playwright
# suite, Hassfest and HACS run only in CI.
set -uo pipefail
cd "$(dirname "$0")/.."
fast=0
case "${1:-}" in
  --fast) fast=1 ;;
  "") ;;
  *) echo "usage: scripts/check.sh [--fast]" >&2; exit 2 ;;
esac

for tool in git python3 uv; do
  command -v "$tool" >/dev/null || { echo "check.sh: $tool is required (see CONTRIBUTING.md)" >&2; exit 1; }
done

log=$(mktemp) || exit 1
trap 'rm -f "$log"' EXIT
failed=()
step() {
  local name=$1; shift
  if ! "$@" >"$log" 2>&1; then
    echo "--- FAIL $name"
    tail -n 80 "$log"
    failed+=("$name")
  fi
}

step "delivery contract" python3 .github/scripts/delivery-contract.py .
step "agent-facing text" python3 .github/scripts/agent-text-check.py .
if [ "$fast" = 1 ]; then
  step "format" uv run --locked ruff format --check .
  step "lint" uv run --locked ruff check .
  step "privacy" uv run --locked scripts/check_public_tree.py
else
  step "contract and agent-text tests" python3 -B -m unittest discover -s .github/scripts -p 'test_*.py'
  step "scripts/check.py --all" uv run --locked scripts/check.py --all
fi

if [ ${#failed[@]} -gt 0 ]; then
  echo "check.sh: ${#failed[@]} failed: ${failed[*]}"
  exit 1
fi
echo "check.sh: passed$([ "$fast" = 1 ] && echo ' (fast; types, structure and tests run in the full check)')"
