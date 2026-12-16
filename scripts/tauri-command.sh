#!/usr/bin/env bash
# Keep the familiar `pnpm tauri build` command safe on macOS.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "${1:-}" == "build" && "$(uname -s)" == "Darwin" ]]; then
  shift
  exec bash "$ROOT_DIR/scripts/build-macos-app.sh" "$@"
fi

exec corepack pnpm exec tauri "$@"
