#!/usr/bin/env bash
set -u

setsid "$@" &
child=$!
pgid=$child

stop_child() {
    # Ignore the group signal in this shell, while pg_virtualenv and the test
    # command receive it. pg_virtualenv then runs its own cluster cleanup trap.
    trap '' HUP INT TERM
    kill -TERM -- "-$pgid" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
    exit 143
}
trap stop_child HUP INT TERM

wait "$child"
status=$?
trap - HUP INT TERM
exit "$status"
