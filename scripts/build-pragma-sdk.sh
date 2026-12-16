#!/usr/bin/env bash
# SDK-only build. Does not change the desktop dependency graph, Home or Runtime.
set -euo pipefail

TASK_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TASK_SDK_SOURCE="$TASK_REPO_ROOT/vendor/pragma/source"

node "$TASK_REPO_ROOT/scripts/materialize-pragma-sdk.mjs"
cd "$TASK_SDK_SOURCE"

# Preserve the upstream pnpm version and unchanged overrides/lock. Installation
# scripts are not authorized; no Desktop, daemon, CLI or other Runtime is selected.
corepack pnpm --filter '@pragma/core...' --filter '@pragma/interpreter...' \
  --filter '@pragma/local-host...' --filter '@pragma/runtime-pi...' \
  install --frozen-lockfile --ignore-scripts
corepack pnpm --filter '@pragma/core...' --filter '@pragma/interpreter...' \
  --filter '@pragma/local-host...' --filter '@pragma/runtime-pi...' run build
