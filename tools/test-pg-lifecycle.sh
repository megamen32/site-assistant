#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
marker=$(mktemp)
run_pid=
cleanup() {
    if [[ -n "$run_pid" ]] && kill -0 "$run_pid" 2>/dev/null; then
        kill -TERM "$run_pid" 2>/dev/null || true
        wait "$run_pid" 2>/dev/null || true
    fi
    rm -f -- "$marker"
}
trap cleanup EXIT

bash "$root/tools/test-pg.sh" bash -ec '
    data="$PG_CLUSTER_CONF_ROOT/../data/18/regress"
    printf "%s\n%s\n" "$data" "$(head -1 "$data/postmaster.pid")" > "$1"
    sleep 120
' bash "$marker" &
run_pid=$!

for _ in {1..240}; do
    if [[ -s "$marker" ]]; then
        break
    fi
    sleep 0.25
done
[[ -s "$marker" ]] || {
    echo "the temporary cluster did not start" >&2
    kill -KILL "$run_pid" 2>/dev/null || true
    wait "$run_pid" 2>/dev/null || true
    exit 1
}

read -r pgdata < "$marker"
read -r server_pid < <(sed -n '2p' "$marker")
[[ -d "$pgdata" && "$server_pid" =~ ^[0-9]+$ ]] || {
    echo "temporary data directory is missing: $pgdata" >&2
    exit 1
}

# This is the failure mode: the run itself is killed, not allowed to run cleanup.
kill -KILL "$run_pid"
wait "$run_pid" 2>/dev/null || true

for _ in {1..240}; do
    if [[ ! -d "$pgdata" && ! -e "/proc/$server_pid" ]]; then
        exit 0
    fi
    sleep 0.25
done

echo "pg_virtualenv survived its killed run: pid=$server_pid data=$pgdata" >&2
exit 1
