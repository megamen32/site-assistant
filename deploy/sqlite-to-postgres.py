#!/usr/bin/env python3
"""Read a SQLite backup and emit a single transactional psql COPY stream."""
import argparse
import pathlib
import sqlite3

TABLES = {
    "projects": ("id", "settings"),
    "calls": ("project", "op", "task", "model", "at", "tokens", "input", "output", "cost", "status"),
    "events": ("seq", "project", "id", "at", "visit", "task", "screen", "target", "author", "kind"),
    "call_details": ("seq", "project", "op", "at", "details"),
    "trace": ("id", "project", "task", "at", "model", "tokens", "status", "request", "response"),
    "owner_login": ("id", "salt", "hash"),
    "owner_sessions": ("digest", "expires"),
    "viewers": ("id", "project", "invite", "expires", "username", "salt", "hash"),
    "viewer_sessions": ("digest", "expires", "viewer"),
}
SEQUENCES = {"events": "seq", "call_details": "seq", "trace": "id", "viewers": "id"}


def field(value):
    if value is None:
        return r"\N"
    if isinstance(value, bytes):
        value = r"\x" + value.hex()
    return str(value).replace("\\", "\\\\").replace("\t", r"\t").replace("\n", r"\n").replace("\r", r"\r")


def emit(source, out):
    if source.execute("PRAGMA quick_check").fetchone() != ("ok",):
        raise SystemExit("SQLite quick_check failed")
    out.write("BEGIN;\n")
    for table in TABLES:
        out.write(f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE;\n")
        out.write(f"DO $$ BEGIN IF EXISTS(SELECT 1 FROM {table}) THEN RAISE EXCEPTION 'destination {table} is not empty'; END IF; END $$;\n")
    for table, columns in TABLES.items():
        pg_cols = ",".join(columns)
        sqlite_cols = pg_cols.replace("seq,", "rowid,", 1) if columns[0] == "seq" else pg_cols
        out.write(f"COPY {table} ({pg_cols}) FROM STDIN;\n")
        n = 0
        for row in source.execute(f"SELECT {sqlite_cols} FROM {table} ORDER BY rowid"):
            out.write("\t".join(map(field, row)) + "\n")
            n += 1
        out.write("\\.\n")
        out.write(f"DO $$ BEGIN IF (SELECT count(*) FROM {table}) <> {n} THEN RAISE EXCEPTION 'row count mismatch in {table}'; END IF; END $$;\n")
    legacy_sequences = dict(source.execute("SELECT name,seq FROM sqlite_sequence"))
    for table, col in SEQUENCES.items():
        high_water = max(0, int(legacy_sequences.get(table, 0)))
        out.write(
            f"SELECT setval(pg_get_serial_sequence('{table}','{col}'),"
            f"greatest(coalesce(max({col}),1),{high_water}),count(*)>0 OR {high_water}>0) FROM {table};\n"
        )
    out.write("COMMIT;\n")


def main():
    import sys

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup", type=pathlib.Path)
    args = parser.parse_args()
    with sqlite3.connect(args.backup.resolve().as_uri() + "?mode=ro", uri=True) as db:
        emit(db, sys.stdout)


if __name__ == "__main__":
    main()
