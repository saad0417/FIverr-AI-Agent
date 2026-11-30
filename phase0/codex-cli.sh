#!/bin/sh
set -eu

if [ "${1:-}" != exec ]; then
  exit 2
fi
shift
exec codex exec --ignore-user-config --ephemeral "$@"
