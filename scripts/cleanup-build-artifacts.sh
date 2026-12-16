#!/usr/bin/env bash
# Audit Classic rollback/scratch directories and optionally remove empty
# installer directories. Rollback apps require an individually reviewed path.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APPLY=0
CUTOFF=""

usage() {
  cat <<'EOF'
Usage:
  ./scripts/cleanup-build-artifacts.sh --before YYYY-MM-DD
  ./scripts/cleanup-build-artifacts.sh --apply --before YYYY-MM-DD

The default is a read-only audit. --apply removes only empty Classic installer
directories strictly before the cutoff. A cutoff never authorizes deletion of
a rollback app, failed app, build scratch with contents, or saved user data.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply)
      APPLY=1
      shift
      ;;
    --before)
      [[ $# -ge 2 ]] || { usage >&2; exit 2; }
      CUTOFF="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "cleanup build artifacts: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

[[ "$CUTOFF" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] \
  || { echo "cleanup build artifacts: --before YYYY-MM-DD is required" >&2; exit 2; }

# macOS `date -j -f '%Y-%m-%d'` inherits the current clock time for omitted
# fields. That makes a date-only cutoff drift during the day and can include
# directories created after midnight. Parse an explicit local midnight so
# `--before 2026-07-27` always means strictly earlier than July 27.
CUTOFF_EPOCH="$(
  date -j -f '%Y-%m-%d %H:%M:%S' "$CUTOFF 00:00:00" '+%s' 2>/dev/null || true
)"
[[ -n "$CUTOFF_EPOCH" ]] \
  || { echo "cleanup build artifacts: invalid cutoff date: $CUTOFF" >&2; exit 2; }

candidate_count=0
candidate_kib=0
empty_count=0
removed_count=0

inspect_root() {
  local root="$1"
  local name_pattern="$2"
  local required_prefix="$3"
  local kind="$4"
  local candidate
  local modified_epoch
  local size_kib
  local first_entry
  local disposition

  while IFS= read -r -d '' candidate; do
    [[ "$candidate" == "$required_prefix"* ]] \
      || { echo "cleanup build artifacts: refused unexpected target: $candidate" >&2; exit 1; }
    modified_epoch="$(stat -f '%m' "$candidate")"
    if (( modified_epoch >= CUTOFF_EPOCH )); then
      continue
    fi
    size_kib="$(du -sk "$candidate" 2>/dev/null | awk '{print $1}')"
    size_kib="${size_kib:-0}"
    candidate_count=$((candidate_count + 1))
    candidate_kib=$((candidate_kib + size_kib))
    disposition="review-$kind"
    if [[ "$kind" == "install" ]]; then
      if [[ -d "$candidate/云宝工作台.app" || -d "$candidate/failed-install.app" ]]; then
        disposition="retain-app"
      elif first_entry="$(find "$candidate" -mindepth 1 -maxdepth 1 -print -quit)" && [[ -z "$first_entry" ]]; then
        disposition="empty"
        empty_count=$((empty_count + 1))
        if [[ "$APPLY" == "1" ]]; then
          # rmdir rechecks emptiness if an installer wrote into it after the scan.
          rmdir -- "$candidate"
          removed_count=$((removed_count + 1))
          disposition="removed-empty"
        fi
      fi
    fi
    printf '%s\t%s KiB\t%s\n' "$disposition" "$size_kib" "$candidate"
  done < <(find "$root" -maxdepth 1 -type d -name "$name_pattern" -print0 2>/dev/null)
}

inspect_root "/private/tmp" "yunbao-workstation-install.*" "/private/tmp/yunbao-workstation-install." install
inspect_root "/tmp" "yunbao-embedded-pet-build.*" "/tmp/yunbao-embedded-pet-build." build

printf 'cleanup build artifacts: inspected %d directories before %s (%.1f MiB on disk)\n' \
  "$candidate_count" "$CUTOFF" "$(awk -v kib="$candidate_kib" 'BEGIN { printf "%.1f", kib / 1024 }')"
printf 'cleanup build artifacts: %d empty installer directories, %d removed\n' "$empty_count" "$removed_count"

printf 'cleanup build artifacts: retained incremental caches (read-only size audit)\n'
for cache in \
  "$ROOT_DIR/apps/desktop/src-tauri/target/pet-swift" \
  "$ROOT_DIR/apps/desktop/src-tauri/target" \
  "$ROOT_DIR/services/orchestrator/build" \
  "$ROOT_DIR/apps/desktop/dist"; do
  if [[ -e "$cache" ]]; then
    du -sh "$cache" 2>/dev/null || true
  fi
done
