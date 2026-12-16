#!/usr/bin/env bash
# Layer 4 操作剧本 · 不扩权。铁律见 CLAUDE.md
# E2E Tauri dev: inject playwright capability only while e2e-testing feature is active.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP="$REPO_ROOT/apps/desktop"
CAP_DIR="$DESKTOP/src-tauri/capabilities"
E2E_CAP="$DESKTOP/src-tauri/e2e-capabilities/e2e.json"
E2E_LINK="$CAP_DIR/e2e.json"
SCHEMA_DIR="$DESKTOP/src-tauri/gen/schemas"
SCHEMA_BACKUP_DIR=""
SCHEMA_NAMES=(
  "acl-manifests.json"
  "capabilities.json"
  "desktop-schema.json"
  "macOS-schema.json"
)

cleanup() {
  rm -f "$E2E_LINK"
  if [[ -n "$SCHEMA_BACKUP_DIR" && -d "$SCHEMA_BACKUP_DIR" ]]; then
    for schema_name in "${SCHEMA_NAMES[@]}"; do
      if [[ -f "$SCHEMA_BACKUP_DIR/$schema_name" ]]; then
        cp -p "$SCHEMA_BACKUP_DIR/$schema_name" "$SCHEMA_DIR/$schema_name"
      else
        rm -f "$SCHEMA_DIR/$schema_name"
      fi
    done
    rm -rf "$SCHEMA_BACKUP_DIR"
    SCHEMA_BACKUP_DIR=""
  fi
}
trap cleanup EXIT INT TERM

SCHEMA_BACKUP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/yunbao-tauri-e2e-schemas.XXXXXX")"
for schema_name in "${SCHEMA_NAMES[@]}"; do
  if [[ -f "$SCHEMA_DIR/$schema_name" ]]; then
    cp -p "$SCHEMA_DIR/$schema_name" "$SCHEMA_BACKUP_DIR/$schema_name"
  fi
done

cp "$E2E_CAP" "$E2E_LINK"
cd "$DESKTOP"
pnpm tauri dev --features e2e-testing --config src-tauri/tauri.e2e.conf.json "$@"
