# Site Assistant: SQLite to PostgreSQL

Create a dedicated database and a non-superuser owner. Keep its credentials
in the deployment's secret store. The app uses DATABASE_URL and runs the
idempotent schema at startup. Set SITE_ASSISTANT_DEFAULT_MODEL to a configured
provider ID to sort that provider first and seed fresh projects with it.

For a dry run, take a consistent SQLite online backup, create the schema in an
empty PostgreSQL database, and pipe the import over an approved private
connection:

    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_site_assistant.sql
    python3 deploy/sqlite-to-postgres.py snapshot.sqlite | psql "$DATABASE_URL" -v ON_ERROR_STOP=1

The backup is sensitive. Do not commit the backup, generated COPY stream,
or credentials. The importer refuses a nonempty destination and checks all
table counts before committing. Keep SQLite as the rollback source until
HTTP, account/session continuity, model traffic and billing have been checked.
At cutover use a fresh backup after quiescing writes. Never run two writers on
the old and new backends behind the same public endpoint.

The optional postgres_contract test requires a disposable database supplied
in SITE_ASSISTANT_POSTGRES_TEST_URL. The test deliberately inserts fixtures.
