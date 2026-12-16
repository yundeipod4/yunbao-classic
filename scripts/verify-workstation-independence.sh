#!/usr/bin/env bash
# Prove that the workstation builds its pet, notch and engine only from this repository.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PET_DIR="$ROOT_DIR/apps/desktop-pet"
VERSION_FILE="$PET_DIR/Vendor/opencode/VERSION"

die() {
  echo "workstation independence: $*" >&2
  exit 1
}

REPOSITORY_ROOT="$(git -C "$ROOT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
[[ "$REPOSITORY_ROOT" == "$ROOT_DIR" ]] \
  || die "verification must run inside the yunbao-workstation Git repository"
[[ "$(cd "$PET_DIR" && pwd -P)" == "$ROOT_DIR/apps/desktop-pet" ]] \
  || die "pet source resolved outside the workstation repository"

required_files=(
  "$ROOT_DIR/.node-version"
  "$ROOT_DIR/rust-toolchain.toml"
  "$PET_DIR/Package.swift"
  "$PET_DIR/build.sh"
  "$PET_DIR/Sources/HermesPetApp.swift"
  "$PET_DIR/Sources/CtyunPetOverlay.swift"
  "$PET_DIR/Sources/DynamicIslandController.swift"
  "$PET_DIR/Sources/MiniIslandController.swift"
  "$PET_DIR/Sources/IslandWorkCardController.swift"
  "$PET_DIR/Resources/pet/pet-host.html"
  "$PET_DIR/Resources/pet/js/yunbao.js"
  "$PET_DIR/Resources/pet/js/pixelbao.js"
  "$PET_DIR/Resources/pet/js/yunbao-pet-data.js"
  "$PET_DIR/Sources/WorkstationActivityProjection.swift"
  "$PET_DIR/Sources/WorkstationActivityView.swift"
  "$ROOT_DIR/scripts/check-embedded-pet-boundary.sh"
)
for required_file in "${required_files[@]}"; do
  [[ -f "$required_file" ]] || die "required repository input is missing: $required_file"
done

# The standalone variant is optional. Validate its pinned inputs when
# present without requiring an extra engine to build the workstation.
if [[ -f "$VERSION_FILE" && -f "$PET_DIR/Vendor/opencode/$(tr -d '[:space:]' < "$VERSION_FILE")/darwin-arm64/opencode.gz" ]]; then
  ENGINE_VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
  ENGINE_DIR="$PET_DIR/Vendor/opencode/$ENGINE_VERSION/darwin-arm64"
  ENGINE_BIN="$ENGINE_DIR/opencode"
  ENGINE_SHA256_FILE="$ENGINE_DIR/opencode.sha256"
  ENGINE_ARCHIVE="$ENGINE_DIR/opencode.gz"
  ENGINE_ARCHIVE_SHA256_FILE="$ENGINE_DIR/opencode.gz.sha256"
  "$ROOT_DIR/scripts/materialize-opencode-runtime.sh"
  [[ -x "$ENGINE_BIN" ]] || die "vendored engine is missing or not executable: $ENGINE_BIN"
  [[ -f "$ENGINE_SHA256_FILE" ]] || die "vendored engine checksum is missing"
  [[ -f "$ENGINE_ARCHIVE" ]] || die "repository engine archive is missing"
  [[ -f "$ENGINE_ARCHIVE_SHA256_FILE" ]] || die "repository engine archive checksum is missing"

  EXPECTED_SHA256="$(awk '{print $1; exit}' "$ENGINE_SHA256_FILE")"
  ACTUAL_SHA256="$(shasum -a 256 "$ENGINE_BIN" | awk '{print $1}')"
  [[ "$ACTUAL_SHA256" == "$EXPECTED_SHA256" ]] || die "vendored engine checksum mismatch"
  EXPECTED_ARCHIVE_SHA256="$(awk '{print $1; exit}' "$ENGINE_ARCHIVE_SHA256_FILE")"
  ACTUAL_ARCHIVE_SHA256="$(shasum -a 256 "$ENGINE_ARCHIVE" | awk '{print $1}')"
  [[ "$ACTUAL_ARCHIVE_SHA256" == "$EXPECTED_ARCHIVE_SHA256" ]] \
    || die "repository engine archive checksum mismatch"
  [[ "$("$ENGINE_BIN" --version | tr -d '[:space:]')" == "$ENGINE_VERSION" ]] \
    || die "vendored engine version mismatch"
  file "$ENGINE_BIN" | grep -q "Mach-O 64-bit executable arm64" \
    || die "vendored engine is not a macOS arm64 executable"

  [[ ! -e "$PET_DIR/.opencode-cache" ]] || die "mutable opencode cache must not exist"
  git check-ignore -q "$ENGINE_BIN" \
    || die "materialized engine must be ignored as a derived build artifact"
  git check-ignore -q "$ENGINE_ARCHIVE" \
    || die "standalone engine archive must stay outside the workstation snapshot"
fi
python3 "$ROOT_DIR/scripts/check-pet-source-boundary.py" --root "$PET_DIR" \
  || die "pet product inputs contain a symlink and are not self-contained"

ACTIVE_BUILD_FILES=(
  "$PET_DIR/build.sh"
  "$ROOT_DIR/scripts/build-embedded-pet.sh"
  "$ROOT_DIR/scripts/build-macos-app.sh"
  "$ROOT_DIR/apps/desktop/src-tauri/tauri.conf.json"
)
if rg -n "yunbao-workstation-companion|ctyun-bot-app|/Applications/.*(云宝|Hermes)|\\.opencode-cache|curl .*opencode|wget .*opencode" \
  "${ACTIVE_BUILD_FILES[@]}"; then
  die "active build path still references an external project, installed app or mutable engine cache"
fi
rg -q 'HERMESPET_INSTALL_STANDALONE:-0' "$PET_DIR/build.sh" \
  || die "direct pet build can install a standalone copy without explicit opt-in"

rg -q '"embedded-pet/云宝桌宠\.app": "embedded-pet/云宝桌宠\.app"' \
  "$ROOT_DIR/apps/desktop/src-tauri/tauri.conf.json" \
  || die "Tauri resource mapping does not point at the repository-built pet"

if rg -n '(@clutch/desktop|@clutch/shared-types|clutch-desktop|clutch_desktop_lib|clutch-orchestrator|clutch\.spec)' \
  "$ROOT_DIR/package.json" \
  "$ROOT_DIR/apps/desktop/package.json" \
  "$ROOT_DIR/apps/desktop/tsconfig.json" \
  "$ROOT_DIR/apps/desktop/src/types.ts" \
  "$ROOT_DIR/apps/desktop/src/services/commandDispatchUtils.ts" \
  "$ROOT_DIR/apps/desktop/src-tauri/Cargo.toml" \
  "$ROOT_DIR/apps/desktop/src-tauri/src/main.rs" \
  "$ROOT_DIR/services/orchestrator/pyproject.toml" \
  "$ROOT_DIR/scripts/build-sidecar.py"; then
  die "active product/build identity still uses an upstream Clutch package or executable"
fi
rg -q 'MAIN_PROCESS=.*Contents/MacOS/yunbao-workstation' \
  "$ROOT_DIR/scripts/install-macos-app.sh" \
  || die "installer does not target the Yunbao Workstation executable"
rg -q 'force_stop_target_processes' "$ROOT_DIR/scripts/install-macos-app.sh" \
  || die "installer has no bounded fallback for stale workstation processes"
rg -q 'previous workstation processes could not be stopped; installation was not changed' \
  "$ROOT_DIR/scripts/install-macos-app.sh" \
  || die "installer can mutate the application before stale processes are cleared"
rg -Fq '"$CUTOFF 00:00:00"' "$ROOT_DIR/scripts/cleanup-build-artifacts.sh" \
  || die "cleanup cutoff is not pinned to explicit local midnight"

if rg -n '(ctyun\.invalid|plugin-updater|plugin-process|updater:default|process:default)' \
  "$ROOT_DIR/apps/desktop/package.json" \
  "$ROOT_DIR/apps/desktop/src-tauri/Cargo.toml" \
  "$ROOT_DIR/apps/desktop/src-tauri/tauri.conf.json" \
  "$ROOT_DIR/apps/desktop/src-tauri/capabilities/default.json" \
  "$ROOT_DIR/apps/desktop/src-tauri/src/lib.rs"; then
  die "dormant external updater stack is still active"
fi

if rg -n '(Contents/Helpers/云宝桌宠|PET_BUNDLE_ID = "com\.ctyun\.pet")' \
  "$ROOT_DIR/services/orchestrator/src/yunbao_data.py"; then
  die "pet settings still target the legacy helper path or standalone preference domain"
fi
if rg -n 'UserDefaults\(suiteName: "com\.ctyun\.pet"\)' \
  "$PET_DIR/Sources/HermesPetApp.swift"; then
  die "embedded pet still imports standalone pet preferences on every launch"
fi
rg -q 'if !AppDelegate\.isEmbeddedInWorkstation' \
  "$PET_DIR/Sources/HermesPetApp.swift" \
  || die "embedded pet does not suppress standalone update UI"
rg -q 'guard !AppDelegate\.isEmbeddedInWorkstation else \{ return \}' \
  "$PET_DIR/Sources/HermesPetApp.swift" \
  || die "embedded pet can still invoke the standalone updater"
if rg -n 'Application Support/(HermesPet|YunbaoWorkstation)/(conversations|embedded-pet)' \
  "$PET_DIR/Sources/OpenCodeHTTPClient.swift" \
  "$PET_DIR/Sources/OpenCodeServerManager.swift"; then
  die "active pet/engine runtime still writes to a historical application-support root"
fi
rg -q '^KEYRING_SERVICE = "com\.ctyun\.yunbao\.workstation"$' \
  "$ROOT_DIR/services/orchestrator/src/credentials/keychain_store.py" \
  || die "provider credentials are not isolated under the workstation keychain service"
rg -q 'YUNBAO_IMPORT_LEGACY_CLUTCH' \
  "$ROOT_DIR/services/orchestrator/src/storage_helper.py" \
  || die "legacy Clutch data import is not explicit opt-in"

python3 - "$ROOT_DIR" <<'PY'
import json
import re
import sys
from pathlib import Path

root = Path(sys.argv[1])
root_package = json.loads((root / "package.json").read_text(encoding="utf-8"))
desktop_package = json.loads(
    (root / "apps/desktop/package.json").read_text(encoding="utf-8")
)
tauri = json.loads(
    (root / "apps/desktop/src-tauri/tauri.conf.json").read_text(encoding="utf-8")
)
def project_value(path: Path, section: str, key: str) -> str:
    text = path.read_text(encoding="utf-8")
    match = re.search(
        rf"(?ms)^\[{re.escape(section)}\]\s*(.*?)(?=^\[|\Z)",
        text,
    )
    if not match:
        raise SystemExit(f"missing [{section}] in {path}")
    value = re.search(
        rf'(?m)^{re.escape(key)}\s*=\s*"([^"]+)"\s*$',
        match.group(1),
    )
    if not value:
        raise SystemExit(f"missing {key} in [{section}] of {path}")
    return value.group(1)


cargo_path = root / "apps/desktop/src-tauri/Cargo.toml"
python_path = root / "services/orchestrator/pyproject.toml"
cargo_version = project_value(cargo_path, "package", "version")
cargo_name = project_value(cargo_path, "package", "name")
python_version = project_value(python_path, "project", "version")
python_name = project_value(python_path, "project", "name")

expected = root_package["version"]
versions = {
    "desktop package": desktop_package["version"],
    "Tauri bundle": tauri["version"],
    "Rust shell": cargo_version,
    "Python sidecar": python_version,
}
drift = {name: value for name, value in versions.items() if value != expected}
if drift:
    raise SystemExit(f"product version drift: expected={expected} actual={drift}")

expected_names = {
    "root": (root_package["name"], "yunbao-workstation"),
    "desktop": (
        desktop_package["name"],
        "@yunbao/workstation-desktop",
    ),
    "Rust": (cargo_name, "yunbao-workstation"),
    "Python": (python_name, "yunbao-workstation-orchestrator"),
}
bad_names = {
    name: actual
    for name, (actual, wanted) in expected_names.items()
    if actual != wanted
}
if bad_names:
    raise SystemExit(f"product package identity drift: {bad_names}")
PY

bash "$ROOT_DIR/scripts/check-embedded-pet-boundary.sh"

echo "workstation independence: repository-local pet and notch, shared execution, isolated runtime and locked product identity verified"
