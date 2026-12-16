#!/usr/bin/env bash
# Prove that no Yunbao pet build can compile or expose the retired
# phone/relay/remote-terminal product surface.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PET_DIR="$ROOT_DIR/apps/desktop-pet"

if [[ "${1:-}" == "--bundle" ]]; then
  # A signed companion owns input gestures and feedback only. A stale
  # standalone executable must never silently become a second runtime.
  resources="${2:?expected companion bundle}/Contents/Resources"
  if [[ -e "$resources/opencode" || -L "$resources/opencode" ]]; then
    echo "pet product boundary: standalone engine in embedded companion" >&2
    exit 1
  fi
  for item in pet/{pet-host.html,gallery.html,gallery.css} pet/js/{yunbao,pixelbao,yunbao-pet-data,gallery,gallery-catalog}.js \
      pet/assets/yunbao/yunbao-{base,eyes,hand-l,hand-r}.png yunbao-face.png \
      forms/f_{00,01,02,03,04,05,10,11,12,21}.png; do
    [[ -s "$resources/$item" && ! -L "$resources/$item" ]] || {
      echo "pet product boundary: missing resource $item" >&2
      exit 1
    }
  done
  exit 0
fi

python3 - "$PET_DIR" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

pet_dir = Path(sys.argv[1])
sources = pet_dir / "Sources"
retired_source_names = {
    "CloudAccount.swift",
    "CloudRelayClient.swift",
    "CommandServer.swift",
    "RemoteTerminal.swift",
}

package_description = json.loads(
    subprocess.run(
        ["swift", "package", "describe", "--type", "json"],
        cwd=pet_dir,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
)
target = next(
    item for item in package_description["targets"] if item["name"] == "CtyunPet"
)
retired_build_sources = retired_source_names.intersection(target.get("sources", []))
if retired_build_sources:
    raise SystemExit(
        "pet product boundary: retired mobile source remains in the build graph: "
        + ", ".join(sorted(retired_build_sources))
    )

retired_files = [name for name in sorted(retired_source_names) if (sources / name).exists()]
if retired_files:
    raise SystemExit(
        "pet product boundary: retired mobile source remains on disk: "
        + ", ".join(retired_files)
    )

reasoning_proxy = (sources / "ReasoningProxy.swift").read_text(encoding="utf-8")
if "requiredLocalEndpoint = .hostPort(" not in reasoning_proxy:
    raise SystemExit(
        "pet product boundary: reasoning proxy is not explicitly bound to loopback"
    )
if "acceptLocalOnly = true" not in reasoning_proxy:
    raise SystemExit(
        "pet product boundary: reasoning proxy does not reject non-local clients"
    )

completion_source = (sources / "HermesPetApp.swift").read_text(encoding="utf-8")
completion_surface = (sources / "DynamicIslandController.swift").read_text(
    encoding="utf-8"
)
if not all(token in completion_source for token in (
    "com.ctyun.yunbao.activity",
    "workstationActivity.consumeFile(",
    "IslandWorkCardController.shared?.display(",
    "CtyunPetOverlay.shared.display(",
)):
    raise SystemExit(
        "pet product boundary: local desktop task-completion event is missing"
    )
if "IslandWorkInfoState.shared.report" not in completion_surface:
    raise SystemExit(
        "pet product boundary: local desktop task-completion presentation is missing"
    )

build_sources = [sources / relative for relative in target.get("sources", [])]
surface = "\n".join(
    source.read_text(encoding="utf-8") for source in sorted(build_sources)
)
entitlements = (pet_dir / "HermesPet.entitlements").read_text(encoding="utf-8")
# Scan the raw recursive SwiftPM source surface. Retired implementation names
# are forbidden even in comments so they cannot quietly return as dead code.
for token in (
    "CommandServer",
    "CloudRelayClient",
    "CloudAccount",
    "RemoteTerminalManager",
    "phoneRunModels",
    "phone-endpoint.txt",
    "relay.hermespet.cc",
    "PushNotification",
    "手机连接地址",
    "让手机远程操控",
):
    if token in surface:
        raise SystemExit(
            f"pet product boundary: retired mobile token remains in product surface: {token}"
        )
if "NWListener(using: NWParameters.tcp, on: .any)" in surface:
    raise SystemExit(
        "pet product boundary: unrestricted inbound TCP listener remains"
    )
for token in ("手机命令接收器", "phone command", "remote phone"):
    if token.lower() in entitlements.lower():
        raise SystemExit(
            f"pet product boundary: retired mobile entitlement description remains: {token}"
        )
PY

echo "pet product boundary: phone, relay and remote-terminal capabilities are absent"
