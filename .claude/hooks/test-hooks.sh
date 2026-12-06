#!/usr/bin/env bash
# Tests format.sh and run-checks.sh with the payloads Claude Code and Codex send,
# on a copy of the hooks in a made-up repository whose path has a space.
# Usage, from the repository root: bash .claude/hooks/test-hooks.sh
set -uo pipefail

hooks="$(cd "$(dirname "$0")" && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"; rm -f "${TMPDIR:-/tmp}/claude-checks-test-$$"' EXIT
repo="$tmp/my project"
failures=0

mkdir -p "$repo/.claude/hooks" "$repo/src/sub"
git -C "$repo" init -q
git -C "$repo" config core.autocrlf false
git -C "$repo" config user.name test
git -C "$repo" config user.email test@example.com
git -C "$repo" commit -q --allow-empty -m init

# A copy of a hook with its command replaced (set or not), e.g.
# use_hook format.sh FORMAT_COMMAND "cmd".
use_hook() {
  awk -v name="$2" -v value="$3" '
    index($0, name "=\"") == 1 { print name "=\"" value "\""; next } { print }
  ' "$hooks/$1" > "$repo/.claude/hooks/$1"
}
# Paths as the agent sends them: Windows paths on Windows, JSON-escaped.
native() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
json() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; failures=$((failures + 1)); }

# --- format.sh: appends a line, so a formatted file ends with "formatted".
use_hook format.sh FORMAT_COMMAND "echo formatted >>"
formatted() { [ "$(tail -n 1 "$1")" = formatted ]; }

printf 'a\n' > "$repo/src/claude.txt"
payload="{\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$(json "$(native "$repo/src/claude.txt")")\"}}"
if printf '%s' "$payload" | bash "$repo/.claude/hooks/format.sh" && formatted "$repo/src/claude.txt"; then
  ok "formats the file Claude Code edits"
else
  fail "formats the file Claude Code edits"
fi

printf 'a\n' > "$repo/src/sub/updated.txt"
printf 'a\n' > "$repo/src/added.txt"
printf 'a\n' > "$repo/src/moved.txt"
patch='*** Begin Patch\n*** Update File: updated.txt\n@@\n+b\n*** Add File: ../added.txt\n+a\n*** Update File: old.txt\n*** Move to: ../moved.txt\n*** Delete File: gone.txt\n*** End Patch'
payload="{\"cwd\":\"$(json "$(native "$repo/src/sub")")\",\"tool_name\":\"apply_patch\",\"tool_input\":{\"command\":\"$patch\"}}"
if printf '%s' "$payload" | bash "$repo/.claude/hooks/format.sh" &&
  formatted "$repo/src/sub/updated.txt" && formatted "$repo/src/added.txt" && formatted "$repo/src/moved.txt"; then
  ok "formats the files a Codex patch adds, updates and moves, relative to its cwd"
else
  fail "formats the files a Codex patch adds, updates and moves, relative to its cwd"
fi

use_hook format.sh FORMAT_COMMAND "false"
payload="{\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$(json "$(native "$repo/src/claude.txt")")\"}}"
printf '%s' "$payload" | bash "$repo/.claude/hooks/format.sh" 2> "$tmp/err"
if [ $? -eq 2 ] && grep -q "Formatting failed" "$tmp/err"; then
  ok "sends the agent back when formatting fails"
else
  fail "sends the agent back when formatting fails"
fi

# --- run-checks.sh: the check passes once the agent has created "fixed". It
# prints colours, quotes and a tab on failure, which the JSON reply must escape.
printf '%s\n' "printf '\\033[31mmissing \"fixed\"\\tfile\\033[0m\\n'" 'test -f fixed' > "$repo/check.sh"
use_hook run-checks.sh CHECK_COMMAND "bash check.sh"
stop="{\"session_id\":\"test-$$\",\"hook_event_name\":\"Stop\",\"stop_hook_active\":false}"
run_checks() { (cd "$repo/src/sub" && printf '%s' "$stop" | bash "$repo/.claude/hooks/run-checks.sh" > "$tmp/out" 2> "$tmp/err"); }
valid_json() { # python3 or python, whichever works
  local py
  for py in python3 python; do
    if "$py" -c 'import json, sys; json.load(sys.stdin)' < "$1" 2> /dev/null; then return 0; fi
  done
  return 1
}

git -C "$repo" add -A
git -C "$repo" commit -q -m files
if run_checks && [ ! -s "$tmp/out" ]; then ok "skips the checks when nothing changed"; else fail "skips the checks when nothing changed"; fi

printf 'change\n' >> "$repo/src/claude.txt"
if run_checks && grep -q '^{"decision":"block","reason":"Checks failed (.*round 1 of 3' "$tmp/out" &&
  grep -q 'missing \\"fixed\\"\\tfile"}$' "$tmp/out" && valid_json "$tmp/out"; then
  ok "sends the agent back with valid JSON when the checks fail, from a subfolder"
else
  fail "sends the agent back with valid JSON when the checks fail, from a subfolder"
  cat "$tmp/out" "$tmp/err"
fi

# Still failing on the last round: the agent is sent back once more, told to stop
# and report the failure, so the owner reads it in the agent's last message. The
# next stop is let through.
run_checks
run_checks
if grep -q '^{"decision":"block","reason":"Checks still fail after 3 rounds' "$tmp/out" && valid_json "$tmp/out" &&
  run_checks && [ ! -s "$tmp/out" ]; then
  ok "after the last round, has the agent report the failure, then lets it stop"
else
  fail "after the last round, has the agent report the failure, then lets it stop"
  cat "$tmp/out" "$tmp/err"
fi

touch "$repo/fixed"
if run_checks && [ ! -s "$tmp/out" ]; then ok "lets the agent stop once the checks pass"; else fail "lets the agent stop once the checks pass"; fi

[ "$failures" -eq 0 ] || { echo "$failures failed"; exit 1; }
