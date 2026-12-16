#!/usr/bin/env bash
# Optional standalone builds only. Classic embeds no OpenCode binary.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PET_DIR="${YUNBAO_PET_SOURCE_DIR:-$ROOT_DIR/apps/desktop-pet}"
VERSION_FILE="$PET_DIR/Vendor/opencode/VERSION"

die() {
  echo "opencode runtime: $*" >&2
  exit 1
}

[[ "$(uname -s)" == "Darwin" ]] || die "the standalone runtime is macOS-only"
[[ -f "$VERSION_FILE" ]] || die "version lock is missing: $VERSION_FILE"

VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
RUNTIME_DIR="$PET_DIR/Vendor/opencode/$VERSION/darwin-arm64"
RUNTIME_BIN="$RUNTIME_DIR/opencode"
RUNTIME_SHA_FILE="$RUNTIME_DIR/opencode.sha256"
ARCHIVE="$RUNTIME_DIR/opencode.gz"
ARCHIVE_SHA_FILE="$RUNTIME_DIR/opencode.gz.sha256"

[[ -f "$RUNTIME_SHA_FILE" ]] || die "runtime checksum is missing"
[[ -f "$ARCHIVE" ]] || die "repository runtime archive is missing: $ARCHIVE"
[[ -f "$ARCHIVE_SHA_FILE" ]] || die "archive checksum is missing"

EXPECTED_RUNTIME_SHA="$(awk '{print $1; exit}' "$RUNTIME_SHA_FILE")"
EXPECTED_ARCHIVE_SHA="$(awk '{print $1; exit}' "$ARCHIVE_SHA_FILE")"
ACTUAL_ARCHIVE_SHA="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
[[ "$ACTUAL_ARCHIVE_SHA" == "$EXPECTED_ARCHIVE_SHA" ]] \
  || die "repository runtime archive checksum mismatch"

if [[ -x "$RUNTIME_BIN" ]]; then
  ACTUAL_RUNTIME_SHA="$(shasum -a 256 "$RUNTIME_BIN" | awk '{print $1}')"
  if [[ "$ACTUAL_RUNTIME_SHA" == "$EXPECTED_RUNTIME_SHA" ]]; then
    echo "opencode runtime: pinned $VERSION already materialized"
    exit 0
  fi
fi

mkdir -p "$RUNTIME_DIR"
NEXT_RUNTIME="$(mktemp "$RUNTIME_DIR/.opencode.next.XXXXXX")"
cleanup() {
  rm -f "$NEXT_RUNTIME"
}
trap cleanup EXIT

gzip -t "$ARCHIVE" || die "repository runtime archive is corrupt"
gzip -dc "$ARCHIVE" > "$NEXT_RUNTIME"
chmod 755 "$NEXT_RUNTIME"
ACTUAL_RUNTIME_SHA="$(shasum -a 256 "$NEXT_RUNTIME" | awk '{print $1}')"
[[ "$ACTUAL_RUNTIME_SHA" == "$EXPECTED_RUNTIME_SHA" ]] \
  || die "materialized runtime checksum mismatch"
file "$NEXT_RUNTIME" | grep -q "Mach-O 64-bit executable arm64" \
  || die "materialized runtime is not a macOS arm64 executable"

mv -f "$NEXT_RUNTIME" "$RUNTIME_BIN"
trap - EXIT
echo "opencode runtime: materialized pinned $VERSION from repository archive"
