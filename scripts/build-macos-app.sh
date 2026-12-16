#!/usr/bin/env bash
# Canonical macOS product build: frontend + sidecar + source-built pet + signed .app.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/apps/desktop"

if [[ "$(uname -s)" != "Darwin" ]]; then
  exec corepack pnpm --dir "$DESKTOP_DIR" exec tauri build "$@"
fi

# A release describes one committed candidate, not a subset of a shared dirty
# checkout. Check all tracked inputs, including future build dependencies.
if ! candidate_status="$(git -C "$ROOT_DIR" status --porcelain --untracked-files=no)"; then
  echo "macOS product build: cannot inspect candidate Git state" >&2
  exit 1
fi
if [[ -n "$candidate_status" ]]; then
  echo "macOS product build: requires a clean committed candidate" >&2
  exit 1
fi
uv run --frozen --project "$ROOT_DIR/services/orchestrator" python \
  "$ROOT_DIR/services/orchestrator/src/build_info.py" --check-clean

bash "$ROOT_DIR/scripts/verify-data-protection.sh"
bash "$ROOT_DIR/scripts/prepare-release-input.sh"

TARGET_TRIPLE=""
ARGS=("$@")
for ((index = 0; index < ${#ARGS[@]}; index++)); do
  if [[ "${ARGS[$index]}" == "--target" ]] && (( index + 1 < ${#ARGS[@]} )); then
    TARGET_TRIPLE="${ARGS[$((index + 1)]]}"
  fi
done

has_bundle_arg=0
for ((index = 0; index < ${#ARGS[@]}; index++)); do
  if [[ "${ARGS[$index]}" == "--bundles" ]]; then
    has_bundle_arg=1
    break
  fi
done
if [[ "$has_bundle_arg" -eq 0 ]]; then
  ARGS+=("--bundles" "app")
fi

# This raw CLI invocation intentionally bypasses the package `tauri` wrapper;
# it prevents recursion while tauri.conf.json runs build-embedded-pet.sh before
# Rust compilation and includes the staged app as a signed bundle resource.
(
  cd "$DESKTOP_DIR"
  corepack pnpm exec tauri build "${ARGS[@]}"
)

TARGET_DIR="$DESKTOP_DIR/src-tauri/target"
if [[ -n "$TARGET_TRIPLE" ]]; then
  TARGET_DIR="$TARGET_DIR/$TARGET_TRIPLE"
fi
BUNDLE_PATH="$TARGET_DIR/release/bundle/macos/云宝工作台.app"
[[ -d "$BUNDLE_PATH" ]] || {
  echo "macOS product build: bundle not found: $BUNDLE_PATH" >&2
  exit 1
}
[[ -x "$BUNDLE_PATH/Contents/MacOS/yunbao-workstation" ]] || {
  echo "macOS product build: Yunbao Workstation executable missing" >&2
  exit 1
}
[[ ! -e "$BUNDLE_PATH/Contents/MacOS/clutch-desktop" ]] || {
  echo "macOS product build: legacy Clutch executable leaked into bundle" >&2
  exit 1
}

for resource in certifi/cacert.pem src/workflow_assets/workflow.schema.json; do
  [[ -f "$BUNDLE_PATH/Contents/Frameworks/$resource" && -f "$BUNDLE_PATH/Contents/Resources/$resource" ]] || {
    echo "macOS product build: sidecar runtime resource missing: $resource" >&2
    exit 1
  }
done

PET_PATH="$BUNDLE_PATH/Contents/Resources/embedded-pet/云宝桌宠.app"
[[ -x "$PET_PATH/Contents/MacOS/CtyunPet" ]] || {
  echo "macOS product build: embedded pet missing from final bundle: $PET_PATH" >&2
  exit 1
}
bash "$ROOT_DIR/scripts/check-embedded-pet-boundary.sh" --bundle "$PET_PATH"

# Tauri signs a release when distribution credentials are configured. Local
# builds deliberately have none, so seal the *already complete* bundle here.
# This is safe for the resource-backed layout: there is no post-sign mutation
# of the app contents. Release automation can provide the same identity via
# YUNBAO_CODESIGN_IDENTITY (or APPLE_SIGNING_IDENTITY).
SIGN_IDENTITY="${YUNBAO_CODESIGN_IDENTITY:-${APPLE_SIGNING_IDENTITY:--}}"
xattr -cr "$BUNDLE_PATH"
if [[ "$SIGN_IDENTITY" == "-" ]]; then
  codesign --force --deep --sign - "$BUNDLE_PATH"
else
  codesign --force --deep --options runtime --sign "$SIGN_IDENTITY" "$BUNDLE_PATH"
fi
codesign --verify --deep --strict "$BUNDLE_PATH"

# Probe the final signed resource, not a developer SDK or a pre-copy candidate.
# Only imports/constructors run: no model, Mission or actual user Home is used.
PRAGMA_PATH="$BUNDLE_PATH/Contents/Resources/pragma-runtime"
PRAGMA_PROBE_HOME="$(mktemp -d /tmp/yunbao-pragma-app-probe.XXXXXX)"
trap 'rm -rf -- "$PRAGMA_PROBE_HOME"' EXIT
env -i HOME="$PRAGMA_PROBE_HOME" PATH="" \
  "$PRAGMA_PATH/bin/node" "$PRAGMA_PATH/host/check-runtime.mjs"
printf 'macOS product build: verified %s\n' "$BUNDLE_PATH"
