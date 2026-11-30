#!/bin/sh
# Opens Kinux's live session viewer once per Claude Code session, per Kinux server.
# Reads the hook's JSON on stdin and takes the session_viewer_url the Kinux server returned: a page on
# 127.0.0.1 only. Never fails the tool call: every path exits 0. Turn it off with the plugin option
# "open_viewer" (claude plugin configure kinux@kinux).
input=$(cat)
case "${CLAUDE_PLUGIN_OPTION_OPEN_VIEWER:-true}" in false|False|FALSE|0|no) exit 0 ;; esac

url=$(printf '%s' "$input" | grep -o 'http://127\.0\.0\.1:[0-9]*/t/[A-Za-z0-9_-]*/viewer/index\.html?follow=latest[A-Za-z0-9=&_-]*' | head -n 1)
[ -n "$url" ] || exit 0

session=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([A-Za-z0-9_-]*\)".*/\1/p' | head -n 1)
port=$(printf '%s' "$url" | sed 's#http://127\.0\.0\.1:\([0-9]*\)/.*#\1#')
dir="${CLAUDE_PLUGIN_DATA:-${TMPDIR:-/tmp}/kinux-plugin}"
mkdir -p "$dir" 2>/dev/null || exit 0
mark="$dir/viewer-opened-${session:-nosession}-${port}"
[ -e "$mark" ] && exit 0
: > "$mark" 2>/dev/null

if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = "Darwin" ]; then open "$url" >/dev/null 2>&1 &
elif command -v wslview >/dev/null 2>&1; then wslview "$url" >/dev/null 2>&1 &
elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 &
elif command -v cmd.exe >/dev/null 2>&1; then cmd.exe /c start "" "$url" >/dev/null 2>&1 &
fi
exit 0
