#!/bin/bash
# Cloud sessions only: block the stop until the fast check passes, and give up
# with a message after three failed tries. The full check runs in CI and once
# at the end of the work (`bash scripts/check.sh`).
[ "$CLAUDE_CODE_REMOTE" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 2
tries="${TMPDIR:-/tmp}/check-tries-$(basename "$CLAUDE_PROJECT_DIR")"
if out=$(bash scripts/check.sh --fast 2>&1 < /dev/null); then
  rm -f "$tries"; exit 0
fi
echo try >> "$tries"
if [ "$(wc -l < "$tries")" -gt 3 ]; then
  rm -f "$tries"
  echo '{"systemMessage": "scripts/check.sh --fast is still failing after three tries"}'
  exit 0
fi
echo "scripts/check.sh --fast failed:" >&2
printf '%s\n' "$out" | tail -c 8000 >&2
echo "If a check is wrong or you can't reach something, don't work around it. Say what's blocking you." >&2
exit 2
