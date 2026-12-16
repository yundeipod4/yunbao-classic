#!/usr/bin/env bash
# Reset only generated desktop release inputs so a previous bundle cannot be
# mistaken for the source currently being packaged. User data is out of scope.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/apps/desktop"
TARGET_ROOT="$DESKTOP_DIR/src-tauri/target"
TARGET_BUNDLE="$TARGET_ROOT/release/bundle/macos/云宝工作台.app"

remove_generated_path() {
  local candidate="$1"
  local allowed_root="$2"

  [[ "$candidate" == "$allowed_root"/* ]] || {
    echo "prepare release input: refused path outside allowlist root: $candidate" >&2
    exit 1
  }
  [[ "$candidate" != "$allowed_root" ]] || {
    echo "prepare release input: refused broad root: $candidate" >&2
    exit 1
  }

  rm -rf -- "$candidate"
  printf 'prepare release input: reset %s\n' "$candidate"
}

remove_generated_path "$DESKTOP_DIR/dist" "$DESKTOP_DIR"
remove_generated_path "$DESKTOP_DIR/node_modules/.vite" "$DESKTOP_DIR/node_modules"
remove_generated_path "$DESKTOP_DIR/node_modules/.vite-temp" "$DESKTOP_DIR/node_modules"
remove_generated_path "$TARGET_BUNDLE" "$TARGET_ROOT"
