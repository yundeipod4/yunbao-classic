#!/usr/bin/env bash
# Build the workstation's embedded pet from source into a deterministic staging area.
#
# This is deliberately separate from the companion's own install location: the
# workstation must never package an old copy from /Applications or ~/Applications.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE_DIR="$ROOT_DIR/apps/desktop/src-tauri/embedded-pet"
STAGED_APP="$STAGE_DIR/云宝桌宠.app"
PET_SOURCE_RELATIVE="apps/desktop-pet"

if [[ "$(uname -s)" != "Darwin" ]]; then
  # `bundle.resources` is parsed for every target before platform-specific
  # Rust code is compiled. Keep an inert placeholder so Windows CI can build
  # the workstation without needing macOS-only Swift tooling.
  mkdir -p "$STAGED_APP"
  touch "$STAGED_APP/.macos-only-placeholder"
  echo "embedded pet: staged inert placeholder (macOS-only helper)"
  exit 0
fi

LOCK_DIR="$STAGE_DIR.lock"
APP_NAME="云宝桌宠.app"

die() {
  echo "embedded pet: $*" >&2
  exit 1
}

REPOSITORY_ROOT="$(git -C "$ROOT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
[[ "$REPOSITORY_ROOT" == "$ROOT_DIR" ]] \
  || die "build entry must run from the yunbao-workstation Git repository: $ROOT_DIR"
PET_SOURCE_COMMIT="$(git -C "$ROOT_DIR" rev-parse HEAD)"

validate_pet() {
  local app="$1"
  local executable="$app/Contents/MacOS/CtyunPet"
  [[ -x "$executable" ]] || die "missing CtyunPet executable: $app"
  [[ -f "$app/Contents/Info.plist" ]] || die "missing Info.plist: $app"
  bash "$ROOT_DIR/scripts/check-embedded-pet-boundary.sh" --bundle "$app"
  local bundle_id
  bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null || true)"
  [[ "$bundle_id" == "com.ctyun.yunbao.companion" ]] || die "unexpected bundle id '$bundle_id' in $app"
  if strings "$executable" \
    | rg -q 'CommandServer|CloudRelayClient|CloudAccount|RemoteTerminalManager|phone-endpoint\.txt|relay\.hermespet\.cc'; then
    die "embedded pet binary still contains the retired phone/relay product surface"
  fi
}

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  die "another embedded-pet build is already running ($LOCK_DIR)"
fi

WORK_DIR="$(mktemp -d /tmp/yunbao-embedded-pet-build.XXXXXX)"
PET_PROJECT_DIR="$WORK_DIR/apps/desktop-pet"
SOURCE_APP="$WORK_DIR/$APP_NAME"
NEXT_DIR="$STAGE_DIR.next.$$"
cleanup() {
  # Only this invocation's committed-source snapshot and assembly directory
  # are disposable. The caller's working tree is never a product input.
  rm -rf "$WORK_DIR" "$NEXT_DIR" "$LOCK_DIR"
}
trap cleanup EXIT

# The repository may legitimately contain unrelated user work. Export the pet
# from HEAD so an uncommitted Swift or resource edit can never leak into the
# signed workstation bundle.
git -C "$ROOT_DIR" archive --format=tar "$PET_SOURCE_COMMIT" apps/desktop-pet | tar -x -C "$WORK_DIR"
[[ -d "$PET_PROJECT_DIR" ]] || die "committed pet source is missing: $PET_PROJECT_DIR"
[[ -f "$PET_PROJECT_DIR/Package.swift" ]] || die "not a Swift pet project: $PET_PROJECT_DIR/Package.swift"
[[ -x "$PET_PROJECT_DIR/build.sh" ]] || die "pet build entry missing: $PET_PROJECT_DIR/build.sh"
[[ -f "$PET_PROJECT_DIR/Sources/HermesPetApp.swift" ]] || die "pet source is incomplete: $PET_PROJECT_DIR/Sources/HermesPetApp.swift"
[[ -f "$PET_PROJECT_DIR/Sources/DynamicIslandController.swift" ]] || die "notch source is incomplete"
[[ -f "$PET_PROJECT_DIR/Sources/MiniIslandController.swift" ]] || die "mini-notch source is incomplete"
python3 "$ROOT_DIR/scripts/check-pet-source-boundary.py" --root "$PET_PROJECT_DIR"

BUILD_ARCHS="${YUNBAO_PET_BUILD_ARCHS:-$(uname -m)}"
CACHE_KEY="$(printf '%s' "$BUILD_ARCHS" | tr ' /' '__')"
PET_SWIFT_CACHE_DIR="${YUNBAO_PET_SWIFT_CACHE_DIR:-$ROOT_DIR/apps/desktop/src-tauri/target/pet-swift/$CACHE_KEY}"
if [[ "${YUNBAO_CLEAN_BUILD:-0}" == "1" ]]; then
  rm -rf "$PET_SWIFT_CACHE_DIR"
fi
mkdir -p "$PET_SWIFT_CACHE_DIR"

echo "embedded pet: committed source $PET_SOURCE_COMMIT ($PET_SOURCE_RELATIVE)"
echo "embedded pet: building companion source ($BUILD_ARCHS)"
echo "embedded pet: Swift incremental cache $PET_SWIFT_CACHE_DIR"
(
  cd "$PET_PROJECT_DIR"
  CTYUN_APP_DISPLAY_NAME="云宝桌宠" \
  CTYUN_BUNDLE_ID="com.ctyun.yunbao.companion" \
  BUILD_ARCHS="$BUILD_ARCHS" \
  HERMES_BUILD_DIR="$PET_SWIFT_CACHE_DIR" \
  HERMESPET_APP_BUNDLE="$SOURCE_APP" \
  HERMESPET_SKIP_INSTALL_COPY=1 \
  ./build.sh
)

validate_pet "$SOURCE_APP"

mkdir -p "$STAGE_DIR"
rm -rf "$NEXT_DIR"
# Clone the signed helper on APFS. Other volumes fall back to ditto.
if ! cp -cR "$SOURCE_APP" "$NEXT_DIR" 2>/dev/null; then
  rm -rf "$NEXT_DIR"
  ditto "$SOURCE_APP" "$NEXT_DIR"
fi
validate_pet "$NEXT_DIR"
codesign --verify --deep --strict "$NEXT_DIR"

# Replace only the generated staging artifact after its complete validation.
rm -rf "$STAGED_APP"
mv "$NEXT_DIR" "$STAGED_APP"
printf 'embedded pet: staged %s\n' "$STAGED_APP"
