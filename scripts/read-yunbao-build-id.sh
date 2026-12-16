#!/usr/bin/env bash
set -euo pipefail

source_json="${1:-}"
[[ -f "$source_json" ]] || {
  echo "build provenance: JSON file not found: $source_json" >&2
  exit 1
}

build_id="$({
  LC_ALL=C /usr/bin/sed -nE \
    's/.*"build_id"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' \
    "$source_json"
} | /usr/bin/head -n 1)"

if [[ ! "$build_id" =~ ^ybw-[0-9a-f]{12}-[0-9a-f]{16}$ ]]; then
  echo "build provenance: invalid or missing build_id" >&2
  exit 1
fi

printf '%s\n' "$build_id"
