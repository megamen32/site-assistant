#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# Exercise a dropped write even when every HTTP request succeeds.
curl() { echo "${CODE:-200}"; }
sleep() { :; }
k3s() {
  case "$*" in
    *'get svc'*) echo 127.0.0.1 ;;
    *site-assistant-postgres*) echo "${PG_ROWS:-1}" ;;
    *backend*) echo "${WEB_ROWS:-1}" ;;
    *) return 1 ;;
  esac
}
export -f curl sleep k3s
check() {
  local result
  result=$(PG_ROWS=$1 WEB_ROWS=$2 bash probe.sh | awk -F '\t' '$1=="result" {print $5}' | paste -sd,)
  [[ $result == "$3" ]] || { echo "Expected $3, got $result" >&2; exit 1; }
}
check 1 1 200,200
check 0 1 503,200
check 1 2 200,503
CODE=502 check 1 1 503,503
