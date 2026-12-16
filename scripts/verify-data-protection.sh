#!/usr/bin/env bash
# Release gate for data continuity across every official main-app build.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SYSTEM_PYTHON="$(command -v python3)"

bash -n "$ROOT_DIR/scripts/install-macos-app.sh"
grep -q '^CONTINUITY_STABILITY_SECONDS=60$' "$ROOT_DIR/scripts/install-macos-app.sh"
"$SYSTEM_PYTHON" -m py_compile "$ROOT_DIR/scripts/yunbao-data-continuity.py"
YUNBAO_DATA_GUARD_PYTHON="$SYSTEM_PYTHON" \
  uv run --project "$ROOT_DIR/services/orchestrator" --extra dev --frozen \
  pytest \
  "$ROOT_DIR/services/orchestrator/tests/test_install_data_continuity.py" \
  "$ROOT_DIR/services/orchestrator/tests/test_run_history.py" \
  "$ROOT_DIR/services/orchestrator/tests/test_cross_session_memory_runtime.py" \
  -q

echo "data protection: build/install continuity, rollback and no-eviction contracts verified"
