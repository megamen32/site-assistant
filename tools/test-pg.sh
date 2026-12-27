#!/usr/bin/env bash
set -eu
# Never inherit the application's database for password and crash tests.
exec pg_virtualenv -t bash -ec '
  export SITE_ASSISTANT_POSTGRES_TEST_URL="postgres://$PGUSER:$PGPASSWORD@localhost:$PGPORT/postgres"
  exec "$@"
' test-pg "$@"
