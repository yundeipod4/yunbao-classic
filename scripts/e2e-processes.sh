#!/usr/bin/env bash
# Shared by both E2E runners. Never infer process ownership from a port/name.
# The caller passes only PIDs returned by its own background launches.
require_e2e_ports_free() {
  command -v lsof >/dev/null || { echo "lsof is required to check E2E ports" >&2; return 1; }
  local port status
  for port in "$@"; do
    if lsof -nP -t -iTCP:"${port}" -sTCP:LISTEN >/dev/null; then
      echo "E2E port ${port} is occupied; leave its owner running and retry after release." >&2
      return 1
    else
      status=$?
      if [[ "$status" -ne 1 ]]; then
        echo "Cannot inspect E2E port ${port} (lsof status ${status})." >&2
        return "$status"
      fi
    fi
  done
}

require_e2e_socket_free() {
  if [[ -e /tmp/clutch-tauri-playwright.sock || -S /tmp/clutch-tauri-playwright.sock ]]; then
    echo "E2E socket is occupied; inspect its owner before retrying." >&2
    return 1
  fi
}

kill_process_tree() {
  local target_pid="${1:-}"
  local child_pid=""
  if [[ ! "$target_pid" =~ ^[0-9]+$ ]]; then
    return 0
  fi
  while IFS= read -r child_pid; do
    if [[ -n "$child_pid" ]]; then
      kill_process_tree "$child_pid"
    fi
  done < <(pgrep -P "$target_pid" 2>/dev/null || true)
  if kill -0 "$target_pid" 2>/dev/null; then
    kill "$target_pid" 2>/dev/null || true
    for _ in $(seq 1 10); do
      kill -0 "$target_pid" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$target_pid" 2>/dev/null; then
      kill -9 "$target_pid" 2>/dev/null || true
    fi
  fi
  wait "$target_pid" 2>/dev/null || true
}
