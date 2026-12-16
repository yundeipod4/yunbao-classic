#!/usr/bin/env bash
# Layer 4 操作剧本 · 不扩权。铁律见 CLAUDE.md。
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: export-run-debug.sh RUN_ID [--base-url URL] [--out PATH] [--token-stdin]

Print the run's diagnostic JSON, or save it to PATH after validating it.
The packaged Yunbao app listens on http://127.0.0.1:8125.
For a development sidecar use --base-url http://127.0.0.1:8124.
For an authenticated local sidecar, pass its session token on standard input
with --token-stdin. Do not use a model API key.
EOF
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  '') usage >&2; exit 1 ;;
esac
run_id="$1"
shift
base_url="http://127.0.0.1:8125"
out_path=""
token_stdin=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-url) base_url="${2:?missing value for --base-url}"; shift 2 ;;
    --out) out_path="${2:?missing value for --out}"; shift 2 ;;
    --token-stdin) token_stdin=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [[ ! "$run_id" =~ ^[a-zA-Z0-9_-]{1,128}$ ]]; then
  echo "Invalid run_id" >&2
  exit 1
fi

base_url="${base_url%/}"
url="${base_url}/api/runs/${run_id}/debug?logs_limit=20&audit_limit=50"
fetch_debug() {
  if (( token_stdin )); then
    if [[ ! "$base_url" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]]; then
      echo "Token input requires an explicit loopback sidecar address." >&2
      return 1
    fi
    local token=''
    IFS= read -r token || [[ -n "$token" ]] || return 1
    if [[ "$token" =~ [[:cntrl:]] || -z "$token" ]]; then
      echo "Invalid sidecar token input" >&2
      return 1
    fi
    printf 'Authorization: Bearer %s\n' "$token" |
      curl -q -fsS --noproxy '*' --header @- "$url"
  else
    curl -q -fsS "$url"
  fi
}

if [[ -z "$out_path" ]]; then
  fetch_debug | python3 -m json.tool
else
  if [[ -d "$out_path" ]]; then
    echo "Expected an output file: $out_path" >&2
    exit 1
  fi
  mkdir -p -- "$(dirname "$out_path")"
  staging=$(mktemp "${out_path}.XXXXXX")
  trap 'rm -f -- "$staging"' EXIT
  fetch_debug | python3 -m json.tool > "$staging"
  mv -f -- "$staging" "$out_path"
  echo "Wrote $out_path"
fi
