#!/usr/bin/env bash
# PostToolUse hook for Claude Code (.claude/settings.json) and Codex
# (.codex/hooks.json): format each file right after the agent edits it, so
# formatting never reaches review. FORMAT_COMMAND gets one file path as its
# last argument.
#
# Claude Code sends the edited file as "file_path". Codex's apply_patch sends a
# patch whose "*** Add File:", "*** Update File:" and "*** Move to:" lines name
# the files, relative to the session's "cwd". Both agents sometimes write files
# with shell commands instead, which this hook doesn't see, so put the
# formatter's check mode in CHECK_COMMAND (run-checks.sh) as well.
set -u

FORMAT_COMMAND="" # No formatter is set up for this project yet

[ -z "$FORMAT_COMMAND" ] && exit 0

input=$(cat)

# JSON string escapes that matter in paths: \\ is a backslash, \n a new line.
unescape() { awk '{ gsub(/\\\\/, "\001"); gsub(/\\n/, "\n"); gsub(/\001/, "\\"); print }'; }

cwd=$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | unescape)
files=$(
  printf '%s' "$input" | sed -n 's/.*"file_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | unescape
  printf '%s' "$input" | unescape | sed -n -e 's/^\*\*\* Add File: //p' -e 's/^\*\*\* Update File: //p' -e 's/^\*\*\* Move to: //p'
)

# The repository root, wherever the session started.
root=$(cd "$(dirname "$0")/../.." && pwd) || exit 0
cd "$root" || exit 0

failed=""
while IFS= read -r file; do
  [ -n "$file" ] || continue
  case "$file" in
    /* | [A-Za-z]:*) ;;
    *) [ -n "$cwd" ] && file="$cwd/$file" ;;
  esac
  [ -f "$file" ] || continue
  if ! output=$(bash -c "$FORMAT_COMMAND \"\$1\"" _ "$file" 2>&1); then
    failed="$failed
Formatting failed for $file ($FORMAT_COMMAND):
$(printf '%s\n' "$output" | tail -n 30)"
  fi
done <<EOF
$files
EOF

if [ -n "$failed" ]; then
  printf '%s\n' "$failed" >&2
  exit 2
fi
exit 0
