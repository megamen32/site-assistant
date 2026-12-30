#!/usr/bin/env bash
set -eu
# Never inherit the application's database for password and crash tests.
# The supervisor gives pg_virtualenv a parent-death signal and an age limit;
# pg_virtualenv's EXIT trap alone cannot clean up after SIGKILL.
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec python3 "$script_dir/run-pg-test.py" pg_virtualenv -t bash -ec '
  export SITE_ASSISTANT_POSTGRES_TEST_URL="postgres://$PGUSER:$PGPASSWORD@localhost:$PGPORT/postgres"
  exec "$@"
' test-pg "$@"
