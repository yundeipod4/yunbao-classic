#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"


python3 scripts/upstream_message_sync_report.py --check
node --test scripts/tests/pragma-sdk-adoption.test.mjs
node --test scripts/tests/pragma-mission-source.test.mjs
node --test scripts/tests/pragma-runtime-package.test.mjs
pnpm --filter @yunbao/workstation-desktop lint
pnpm build
  # Direct comparisons require a separately acquired, pinned macOS Web cache.
  # Keep the tests in the tree. Never ship a copy of that application.
  (
    cd apps/desktop
    files=$(rg -l 'g2LiveDistTestReference' src -g '*.test.ts' -g '*.test.tsx' | sort)
    exclusions=()
    while IFS= read -r file; do
      exclusions+=(--exclude "$file")
    done <<< "$files"
    echo "Source checks: $((${#exclusions[@]} / 2)) external reference suites not run."
    pnpm exec vitest run "${exclusions[@]}"
  )
(cd services/orchestrator && uv sync --extra dev --frozen && uv run --frozen pytest)
services/orchestrator/.venv/bin/python -m pytest \
  scripts/tests/test_developer_diagnostics.py \
  scripts/tests/test_pre_commit_environment.py \
  scripts/tests/test_pragma_observation_handshake.py \
  scripts/tests/test_release_source_boundary.py \
  scripts/tests/test_pet_activity_projection.py \
  scripts/tests/test_check_active_ui_owners.py \
  scripts/tests/test_tauri_e2e_cleanup.py \
  scripts/tests/test_e2e_sidecar_owner.py
  python3 scripts/check-active-ui-owners.py --check
./scripts/verify-workstation-independence.sh

# E2E tests are heavy. Run only when explicitly requested.
if [[ "${1:-}" == "--e2e" ]]; then
  ./scripts/run-e2e.sh
elif [[ "${1:-}" == "--e2e-real" ]]; then
  ./scripts/run-e2e-real.sh
fi
