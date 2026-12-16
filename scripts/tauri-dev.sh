#!/usr/bin/env bash
# Compatibility entry for pnpm tauri:dev:sh.
set -eu
exec node "$(dirname "$0")/run-tauri-dev.mjs" "$@"
