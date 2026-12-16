#!/usr/bin/env bash
# E2E: API smoke + MVP closed-loop + desktop full UI (isolated sandbox).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

source "$root/scripts/e2e-processes.sh"
require_e2e_ports_free 8124 3000
require_e2e_socket_free

chmod +x scripts/e2e-sandbox-setup.sh
E2E_ROOT="$(env -u CLUTCH_E2E_ROOT ./scripts/e2e-sandbox-setup.sh)"
# shellcheck disable=SC1091
source runs/verification/.e2e-env
sidecar_port="${CLUTCH_E2E_SIDECAR_PORT:?sandbox sidecar port is required}"
if [[ "$sidecar_port" != "8124" ]]; then
  echo "Refusing non-dev E2E sidecar port: $sidecar_port" >&2
  exit 1
fi

sidecar_pid=""
tauri_pid=""
vite_pid=""
e2e_started_tauri=0

cleanup() {
  if [[ -n "${tauri_pid:-}" ]]; then
    kill_process_tree "$tauri_pid"
    tauri_pid=""
  fi
  if [[ -n "${vite_pid:-}" ]]; then
    kill_process_tree "$vite_pid"
    vite_pid=""
  fi
  if [[ -n "${sidecar_pid:-}" ]]; then
    kill_process_tree "$sidecar_pid"
    sidecar_pid=""
  fi
  if [[ -n "${E2E_ROOT:-}" && -d "${E2E_ROOT}" && "${E2E_ROOT}" == *"clutch-e2e"* ]]; then
    rm -rf "${E2E_ROOT}"
  fi
  if [[ "$e2e_started_tauri" == 1 ]]; then rm -f /tmp/clutch-tauri-playwright.sock; fi
}
trap cleanup EXIT

mkdir -p runs/verification
log="runs/verification/$(date +%Y-%m-%d)-e2e-full.log"

# Playwright browsers (desktop E2E); API tests use Node WebSocket only.
(cd e2e && pnpm exec playwright install chromium webkit)

wait_sidecar() {
  for _ in $(seq 1 60); do
    curl -sf "http://127.0.0.1:${sidecar_port}/health" >/dev/null && return 0
    sleep 0.5
  done
  echo "Sidecar health check failed" >&2
  return 1
}

wait_vite() {
  for _ in $(seq 1 60); do
    curl -sf http://127.0.0.1:3000 >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  echo "Vite dev server not ready on :3000" >&2
  return 1
}

wait_tauri_ready() {
  for _ in $(seq 1 180); do
    if curl -sf http://127.0.0.1:3000 >/dev/null 2>&1 \
      && curl -sf "http://127.0.0.1:${sidecar_port}/health" >/dev/null \
      && [[ -S /tmp/clutch-tauri-playwright.sock ]]; then
      return 0
    fi
    sleep 1
  done
  echo "Tauri app + sidecar + playwright socket not ready" >&2
  return 1
}

{
  trap cleanup EXIT
  echo "=== API E2E ==="
  (cd services/orchestrator && env CLUTCH_E2E_FAKE_LLM="${CLUTCH_E2E_FAKE_LLM:-}" \
    CLUTCH_STORAGE_DIR="${CLUTCH_STORAGE_DIR:-}" \
    CLUTCH_AGENTS_DIR="${CLUTCH_AGENTS_DIR:-}" \
    CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" \
    CLUTCH_WORKSPACES_FILE="${CLUTCH_WORKSPACES_FILE:-}" \
    CLUTCH_RUN_HISTORY_DIR="${CLUTCH_RUN_HISTORY_DIR:-}" \
    CLUTCH_TOOLS_CONFIG="${CLUTCH_TOOLS_CONFIG:-}" \
    CLUTCH_MODELS_CONFIG="${CLUTCH_MODELS_CONFIG:-}" \
    uv run uvicorn src.main:app --host 127.0.0.1 --port "$sidecar_port") &
  sidecar_pid=$!
  wait_sidecar
  (cd e2e && env CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" pnpm test:api)

  kill_process_tree "$sidecar_pid"
  sidecar_pid=""
  sleep 2
  require_e2e_ports_free "$sidecar_port" 3000

  echo "=== Hybrid concurrent sessions API E2E (real PTY spawn) ==="
  (cd services/orchestrator && env CLUTCH_E2E_FAKE_LLM="${CLUTCH_E2E_FAKE_LLM:-}" \
    CLUTCH_E2E_FAKE_HYBRID=1 \
    CLUTCH_RUNTIME_MODE=hybrid \
    CLUTCH_SHELL_MAX_SESSIONS=8 \
    CLUTCH_STORAGE_DIR="${CLUTCH_STORAGE_DIR:-}" \
    CLUTCH_AGENTS_DIR="${CLUTCH_AGENTS_DIR:-}" \
    CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" \
    CLUTCH_WORKSPACES_FILE="${CLUTCH_WORKSPACES_FILE:-}" \
    CLUTCH_RUN_HISTORY_DIR="${CLUTCH_RUN_HISTORY_DIR:-}" \
    CLUTCH_TOOLS_CONFIG="${CLUTCH_TOOLS_CONFIG:-}" \
    CLUTCH_MODELS_CONFIG="${CLUTCH_MODELS_CONFIG:-}" \
    uv run uvicorn src.main:app --host 127.0.0.1 --port "$sidecar_port") &
  sidecar_pid=$!
  wait_sidecar
  (cd e2e && env CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" \
    CLUTCH_RUNTIME_MODE=hybrid \
    CLUTCH_E2E_FAKE_HYBRID=1 \
    pnpm test:hybrid-api)

  kill_process_tree "$sidecar_pid"
  sidecar_pid=""
  sleep 2
  require_e2e_ports_free "$sidecar_port" 3000
  require_e2e_socket_free

  echo "=== Desktop E2E ==="
  (cd apps/desktop && pnpm dev) &
  vite_pid=$!
  wait_vite
  set +e
  (cd apps/desktop && env CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" \
    CLUTCH_E2E_FAKE_LLM="${CLUTCH_E2E_FAKE_LLM:-}" \
    CLUTCH_WORKSPACES_FILE="${CLUTCH_WORKSPACES_FILE:-}" \
    CLUTCH_RUN_HISTORY_DIR="${CLUTCH_RUN_HISTORY_DIR:-}" \
    CLUTCH_TOOLS_CONFIG="${CLUTCH_TOOLS_CONFIG:-}" \
    CLUTCH_MODELS_CONFIG="${CLUTCH_MODELS_CONFIG:-}" \
    pnpm tauri:e2e) &
  tauri_pid=$!
  e2e_started_tauri=1
  desktop_status=0
  if wait_tauri_ready; then
    (cd e2e && env CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" pnpm test:desktop) || desktop_status=$?
    if [[ "$desktop_status" -eq 0 ]]; then
      (cd e2e && env CLUTCH_E2E_SANDBOX="${CLUTCH_E2E_SANDBOX:-}" pnpm test:visual-browser) || desktop_status=$?
    fi
  else
    desktop_status=1
  fi

  kill_process_tree "$tauri_pid"
  kill_process_tree "$vite_pid"
  tauri_pid=""
  vite_pid=""
  if [[ "$e2e_started_tauri" == 1 ]]; then rm -f /tmp/clutch-tauri-playwright.sock; fi
  if [[ "$desktop_status" -ne 0 ]]; then
    exit "$desktop_status"
  fi
  exit 0
} 2>&1 | tee "$root/$log"
exit "${PIPESTATUS[0]:-0}"
