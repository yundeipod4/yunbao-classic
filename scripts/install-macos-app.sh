#!/usr/bin/env bash
# Install the already verified macOS product bundle without a DMG or manual drag.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_APP="${1:-$ROOT_DIR/apps/desktop/src-tauri/target/release/bundle/macos/云宝工作台.app}"
TARGET_APP="${YUNBAO_INSTALL_PATH:-/Applications/云宝工作台.app}"
SOURCE_BUILD_MANIFEST="$SOURCE_APP/Contents/Resources/yunbao-build-info.json"
BUILD_ID_READER="$ROOT_DIR/scripts/read-yunbao-build-id.sh"
DATA_GUARD="$ROOT_DIR/scripts/yunbao-data-continuity.py"

die() {
  echo "install macOS app: $*" >&2
  exit 1
}

[[ "$(uname -s)" == "Darwin" ]] || die "macOS only"
[[ -d "$SOURCE_APP/Contents/MacOS" ]] || die "invalid source app: $SOURCE_APP"
[[ -x "$SOURCE_APP/Contents/MacOS/yunbao-workstation" ]] \
  || die "source bundle has no Yunbao Workstation executable"
[[ ! -e "$SOURCE_APP/Contents/MacOS/clutch-desktop" ]] \
  || die "source bundle still contains the legacy Clutch executable"
[[ -x "$SOURCE_APP/Contents/Resources/embedded-pet/云宝桌宠.app/Contents/MacOS/CtyunPet" ]] \
  || die "source bundle has no validated embedded pet"
[[ -f "$SOURCE_BUILD_MANIFEST" ]] \
  || die "source bundle has no build provenance manifest"
EXPECTED_BUILD_ID="$(bash "$BUILD_ID_READER" "$SOURCE_BUILD_MANIFEST" 2>/dev/null)" \
  || die "source bundle build provenance manifest is invalid"
[[ -n "$EXPECTED_BUILD_ID" ]] || die "source bundle build id is empty"
[[ -f "$DATA_GUARD" ]] || die "user data continuity guard is missing"
PYTHON3_BIN="$(command -v python3 || true)"
[[ -n "$PYTHON3_BIN" ]] || die "python3 is required for the user data continuity guard"
codesign --verify --deep --strict "$SOURCE_APP"
bash "$ROOT_DIR/scripts/check-embedded-pet-boundary.sh" --bundle \
  "$SOURCE_APP/Contents/Resources/embedded-pet/云宝桌宠.app"

BACKUP_DIR="$(mktemp -d /tmp/yunbao-workstation-install.XXXXXX)"
BACKUP_APP="$BACKUP_DIR/云宝工作台.app"
HEALTH_RESPONSE="$BACKUP_DIR/health.json"
DATA_ROOT="$HOME/Library/Application Support/yunbao-workstation"
DATA_BACKUP_ROOT="${YUNBAO_DATA_BACKUP_ROOT:-$HOME/Library/Application Support/yunbao-workstation-backups}"
mkdir -p "$DATA_BACKUP_ROOT"
chmod 700 "$DATA_BACKUP_ROOT"
DATA_RECOVERY_DIR="$(mktemp -d "$DATA_BACKUP_ROOT/install-$EXPECTED_BUILD_ID.XXXXXX")"
DATA_BACKUP="$DATA_RECOVERY_DIR/pre-install"
FAILED_DATA="$DATA_RECOVERY_DIR/failed-install"
WEBVIEW_ROOT="$HOME/Library/WebKit/com.ctyun.yunbao.workstation"
WEBVIEW_BACKUP="$DATA_RECOVERY_DIR/webview-pre-install"
FAILED_WEBVIEW="$DATA_RECOVERY_DIR/webview-failed-install"
# A real post-install clear_messages regression landed 55 seconds after the
# recovery snapshot, beyond the previous 15-second gate. Use the guard's full
# supported window so delayed WebView actions cannot escape install rollback.
CONTINUITY_STABILITY_SECONDS=60
MAIN_PROCESS="$TARGET_APP/Contents/MacOS/yunbao-workstation"
LEGACY_MAIN_PROCESS="$TARGET_APP/Contents/MacOS/clutch-desktop"
PET_PROCESS="$TARGET_APP/Contents/Resources/embedded-pet/云宝桌宠.app/Contents/MacOS/CtyunPet"
SIDECAR_PROCESS="$TARGET_APP/Contents/MacOS/orchestrator"
RUNTIME_ENGINE="$HOME/Library/Application Support/yunbao-workstation/embedded-pet/bin/opencode"
LEGACY_ENGINE_ROOT="$HOME/Library/Application Support/HermesPet"
LEGACY_WORKSTATION_ENGINE_ROOT="$HOME/Library/Application Support/YunbaoWorkstation/embedded-pet"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
restore_previous() {
  [[ -d "$TARGET_APP" ]] && mv "$TARGET_APP" "$BACKUP_DIR/failed-install.app" || true
  [[ -d "$BACKUP_APP" ]] && mv "$BACKUP_APP" "$TARGET_APP" || true
}

launch_installed_app() {
  local executable="$TARGET_APP/Contents/MacOS/yunbao-workstation"
  if [[ ! -x "$executable" ]]; then
    executable="$TARGET_APP/Contents/MacOS/clutch-desktop"
  fi
  [[ -x "$executable" ]] || return 1
  # LaunchServices can keep the rollback bundle registered under the same
  # bundle identifier and make `open` start that obsolete path. Explicitly
  # unregister the rollback copy and register /Applications before opening.
  # LaunchServices, rather than an installer-shell background job, owns the
  # process lifetime after this function returns.
  [[ -d "$BACKUP_APP" ]] && "$LSREGISTER" -u "$BACKUP_APP" >/dev/null 2>&1 || true
  "$LSREGISTER" -f "$TARGET_APP" >/dev/null 2>&1
  open -n -g "$TARGET_APP"
}

stop_target_processes() {
  pkill -f "^$MAIN_PROCESS$" 2>/dev/null || true
  pkill -f "^$LEGACY_MAIN_PROCESS$" 2>/dev/null || true
  # PyInstaller uses a parent/worker pair. If the Tauri parent is force-killed,
  # either process can be re-parented to launchd and keep port 8125 alive,
  # producing a false-positive health check for the next installation.
  pkill -f "^$SIDECAR_PROCESS$" 2>/dev/null || true
  # During the resource-backed packaging migration, the prior installed build may
  # still have its pet under Helpers. Both patterns are constrained to this exact
  # workstation bundle, so an independent companion app is never touched.
  pkill -f "^$PET_PROCESS$" 2>/dev/null || true
  pkill -f "^$TARGET_APP/Contents/Helpers/云宝桌宠.app/Contents/MacOS/CtyunPet$" 2>/dev/null || true
  # CtyunPet launches the bundled online engine as a child.  When a previous
  # workstation is force-stopped that child can be re-parented to launchd, so
  # stopping only the app leaves a stale listener behind for every install.
  # This pattern targets only the workstation-specific writable copy.
  pkill -f "^$RUNTIME_ENGINE serve " 2>/dev/null || true
}

target_processes_running() {
  pgrep -f "^$MAIN_PROCESS$" >/dev/null \
    || pgrep -f "^$LEGACY_MAIN_PROCESS$" >/dev/null \
    || pgrep -f "^$SIDECAR_PROCESS$" >/dev/null \
    || pgrep -f "^$PET_PROCESS$" >/dev/null \
    || pgrep -f "^$TARGET_APP/Contents/Helpers/云宝桌宠.app/Contents/MacOS/CtyunPet$" >/dev/null \
    || pgrep -f "^$RUNTIME_ENGINE serve " >/dev/null
}

force_stop_target_processes() {
  pkill -9 -f "^$MAIN_PROCESS$" 2>/dev/null || true
  pkill -9 -f "^$LEGACY_MAIN_PROCESS$" 2>/dev/null || true
  pkill -9 -f "^$SIDECAR_PROCESS$" 2>/dev/null || true
  pkill -9 -f "^$PET_PROCESS$" 2>/dev/null || true
  pkill -9 -f "^$TARGET_APP/Contents/Helpers/云宝桌宠.app/Contents/MacOS/CtyunPet$" 2>/dev/null || true
  pkill -9 -f "^$RUNTIME_ENGINE serve " 2>/dev/null || true
}

ensure_target_processes_stopped() {
  stop_target_processes
  for _attempt in {1..10}; do
    if ! target_processes_running; then
      return 0
    fi
    sleep 1
  done
  force_stop_target_processes
  sleep 1
  ! target_processes_running
}

cleanup_legacy_generated_runtimes() {
  # Pre-independence builds stored generated OpenCode files in these two roots.
  # Remove only exact generated engine/config artifacts on every install. User
  # conversations, preferences and independently installed ~/.opencode remain.
  pkill -f "^$LEGACY_ENGINE_ROOT/bin/opencode serve " 2>/dev/null || true
  pkill -f "^$LEGACY_WORKSTATION_ENGINE_ROOT/bin/opencode serve " 2>/dev/null || true
  rm -f "$LEGACY_ENGINE_ROOT/bin/opencode"
  rm -rf "$LEGACY_ENGINE_ROOT/opencode-global"
  rm -rf "$LEGACY_WORKSTATION_ENGINE_ROOT"
}

maybe_cleanup_legacy_generated_runtimes() {
  if [[ "${YUNBAO_CLEAN_LEGACY_RUNTIMES:-0}" != "1" ]]; then
    return
  fi
  cleanup_legacy_generated_runtimes
}

rollback_running_install() {
  if ! ensure_target_processes_stopped; then
    die "$1; failed app could not be stopped and previous app remains at $BACKUP_APP"
  fi
  restore_previous
  local restore_failed=0
  "$PYTHON3_BIN" "$DATA_GUARD" restore "$DATA_ROOT" "$DATA_BACKUP" "$FAILED_DATA" \
    || restore_failed=1
  "$PYTHON3_BIN" "$DATA_GUARD" restore-webview \
    "$WEBVIEW_ROOT" "$WEBVIEW_BACKUP" "$FAILED_WEBVIEW" \
    || restore_failed=1
  if [[ "$restore_failed" == "1" ]]; then
    die "$1; user data restore failed; durable recovery set remains at $DATA_RECOVERY_DIR"
  fi
  [[ -d "$TARGET_APP" ]] && launch_installed_app || true
  die "$1; previous app and user data restored when available"
}

# Stop only this product's main process. The app owns and cleans up its pet and
# sidecar; never use a bare `killall CtyunPet`, which could kill an independent
# desktop pet installation.
if [[ -d "$TARGET_APP" && "${YUNBAO_ALLOW_EMPTY_INSTALL_SOURCE:-0}" != 1 ]]; then
  "$PYTHON3_BIN" "$DATA_GUARD" check-install-source "$DATA_ROOT" "$DATA_BACKUP_ROOT" \
    || die "existing app and data left in place; verify install source"
fi
ensure_target_processes_stopped \
  || die "previous workstation processes could not be stopped; installation was not changed"
"$PYTHON3_BIN" "$DATA_GUARD" snapshot "$DATA_ROOT" "$DATA_BACKUP" \
  || die "user data snapshot failed; installation was not changed"
"$PYTHON3_BIN" "$DATA_GUARD" snapshot-webview "$WEBVIEW_ROOT" "$WEBVIEW_BACKUP" \
  || die "WebView data snapshot failed; installation was not changed"
maybe_cleanup_legacy_generated_runtimes
# Leave previous engine files intact for rollback and historical installations.
if [[ -d "$TARGET_APP" ]]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi
if ! cp -cR "$SOURCE_APP" "$TARGET_APP" 2>/dev/null; then
  # clonefile is effectively free on the common same-volume APFS layout.
  # External/non-APFS build volumes fall back to a normal recursive copy.
  [[ -d "$TARGET_APP" ]] && mv "$TARGET_APP" "$BACKUP_DIR/failed-clone-copy.app"
  if ! cp -R "$SOURCE_APP" "$TARGET_APP"; then
    restore_previous
    die "copy failed; previous app restored"
  fi
fi
if ! codesign --verify --deep --strict "$TARGET_APP"; then
  restore_previous
  die "installed app signature check failed; previous app restored"
fi

launch_installed_app || rollback_running_install "installed app could not be launched"
for _attempt in {1..20}; do
  if curl -fsS --max-time 2 http://127.0.0.1:8125/health >/dev/null 2>&1 \
    && pgrep -f "$PET_PROCESS" >/dev/null; then
    break
  fi
  sleep 2
done
curl -fsS --max-time 2 http://127.0.0.1:8125/health -o "$HEALTH_RESPONSE" \
  || rollback_running_install "installed app did not pass health check"
ACTUAL_BUILD_ID="$(bash "$BUILD_ID_READER" "$HEALTH_RESPONSE" 2>/dev/null)" \
  || rollback_running_install "installed sidecar returned no build provenance"
[[ "$ACTUAL_BUILD_ID" == "$EXPECTED_BUILD_ID" ]] \
  || rollback_running_install "installed sidecar build id does not match source bundle"
pgrep -f "^$MAIN_PROCESS$" >/dev/null \
  || rollback_running_install "installed workstation process not found"
pgrep -f "^$PET_PROCESS$" >/dev/null \
  || rollback_running_install "embedded pet process not found"
[[ "$(pgrep -f "^$MAIN_PROCESS$" | wc -l | tr -d ' ')" == "1" ]] \
  || rollback_running_install "expected exactly one workstation process"
SIDECAR_COUNT="$(pgrep -f "^$SIDECAR_PROCESS$" | wc -l | tr -d ' ')"
[[ "$SIDECAR_COUNT" -ge 1 && "$SIDECAR_COUNT" -le 2 ]] \
  || rollback_running_install "expected one orchestrator service (one or two frozen-runtime processes)"
[[ "$(pgrep -f "^$PET_PROCESS$" | wc -l | tr -d ' ')" == "1" ]] \
  || rollback_running_install "expected exactly one embedded pet process"

bash "$ROOT_DIR/scripts/check-embedded-pet-boundary.sh" --bundle \
  "$TARGET_APP/Contents/Resources/embedded-pet/云宝桌宠.app" \
  || rollback_running_install "embedded companion boundary changed during installation"
if pgrep -f "^$RUNTIME_ENGINE serve " >/dev/null; then
  rollback_running_install "legacy desktop pet engine unexpectedly running"
fi

# Legacy generated runtimes are outside the active product path. Clean them
# only when the caller explicitly opted in; installation itself never deletes
# historical caches or directories.
maybe_cleanup_legacy_generated_runtimes
if [[ "${YUNBAO_CLEAN_LEGACY_RUNTIMES:-0}" == "1" ]]; then
  [[ ! -e "$LEGACY_WORKSTATION_ENGINE_ROOT" ]] \
    || rollback_running_install "legacy workstation engine root was recreated"
fi
sleep 3
curl -fsS --max-time 2 http://127.0.0.1:8125/health -o "$HEALTH_RESPONSE" \
  || rollback_running_install "installed app did not remain healthy"
ACTUAL_BUILD_ID="$(bash "$BUILD_ID_READER" "$HEALTH_RESPONSE" 2>/dev/null)" \
  || rollback_running_install "installed sidecar lost build provenance"
[[ "$ACTUAL_BUILD_ID" == "$EXPECTED_BUILD_ID" ]] \
  || rollback_running_install "installed sidecar build changed after launch"
pgrep -f "^$MAIN_PROCESS$" >/dev/null \
  || rollback_running_install "installed workstation did not remain running"
"$PYTHON3_BIN" "$DATA_GUARD" verify "$DATA_ROOT" "$DATA_BACKUP" \
  || rollback_running_install "user data continuity check failed"
"$PYTHON3_BIN" "$DATA_GUARD" verify-webview "$WEBVIEW_ROOT" "$WEBVIEW_BACKUP" \
  || rollback_running_install "WebView data continuity check failed"
"$PYTHON3_BIN" "$DATA_GUARD" watch "$DATA_ROOT" "$DATA_BACKUP" \
  --seconds "$CONTINUITY_STABILITY_SECONDS" --interval 3 \
  || rollback_running_install "user data continuity stability check failed"

curl -fsS --max-time 2 http://127.0.0.1:8125/health -o "$HEALTH_RESPONSE" \
  || rollback_running_install "installed app lost health during data stability check"
ACTUAL_BUILD_ID="$(bash "$BUILD_ID_READER" "$HEALTH_RESPONSE" 2>/dev/null)" \
  || rollback_running_install "installed sidecar lost build provenance during data stability check"
[[ "$ACTUAL_BUILD_ID" == "$EXPECTED_BUILD_ID" ]] \
  || rollback_running_install "installed sidecar build changed during data stability check"
"$PYTHON3_BIN" "$DATA_GUARD" verify-webview "$WEBVIEW_ROOT" "$WEBVIEW_BACKUP" \
  || rollback_running_install "WebView data changed during stability check"

[[ "$(pgrep -f "^$PET_PROCESS$" | wc -l | tr -d ' ')" == "1" ]] \
  || rollback_running_install "expected one companion after the data stability check"
if pgrep -f "^$RUNTIME_ENGINE serve " >/dev/null; then
  rollback_running_install "legacy desktop pet engine started during the data stability check"
fi

printf 'install macOS app: installed %s (build %s)\n' "$TARGET_APP" "$EXPECTED_BUILD_ID"
printf 'install macOS app: durable pre-install user data snapshot retained at %s\n' "$DATA_BACKUP"
printf 'install macOS app: durable pre-install WebView snapshot retained at %s\n' "$WEBVIEW_BACKUP"
if [[ -d "$BACKUP_APP" ]]; then
  printf 'install macOS app: verified; previous app preserved at %s\n' "$BACKUP_APP"
else
  printf 'install macOS app: verified; no previous app required a backup; user data snapshot preserved at %s\n' "$DATA_BACKUP"
fi

# Rollback apps are recoverable user assets, not disposable build scratch.
# Report their exact accumulation after every install but never prune them
# without a separate, explicit user-approved cleanup.
BACKUP_SUMMARY="$(
  find /private/tmp -maxdepth 1 -type d -name 'yunbao-workstation-install.*' -print0 2>/dev/null |
    while IFS= read -r -d '' previous_dir; do
      for bundle in "$previous_dir/云宝工作台.app" "$previous_dir/failed-install.app"; do
        if [[ -d "$bundle" && ! -L "$bundle" ]]; then
          du -sk "$bundle" 2>/dev/null || true
        fi
      done
    done |
    awk '{ total += $1; count += 1 } END { printf "%d %.1f", count, total / 1024 }'
)"
read -r RETAINED_BACKUP_COUNT RETAINED_BACKUP_MIB <<< "$BACKUP_SUMMARY"
if [[ "${RETAINED_BACKUP_COUNT:-0}" -gt 0 ]]; then
  printf 'install macOS app: retained rollback and failed app bundles: %s (%s MiB); automatic cleanup disabled\n' \
    "$RETAINED_BACKUP_COUNT" "$RETAINED_BACKUP_MIB"
fi
