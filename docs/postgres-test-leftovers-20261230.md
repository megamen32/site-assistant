# PostgreSQL test-cluster leftovers — 2026-12-30

Snapshot from `roomhacker-server-100` at **2026-12-30 07:46:10 MSK**. This is an
inventory only. No process or directory in this table was stopped or deleted;
the coordinator decides what to do with it.

## Owner and launcher

The owning project is **Site Assistant**
(`/home/roomhacker/dombrowser/site-assistant`). The tracked callers found are:

- `tools/test-pg.sh`: `pg_virtualenv -t bash -ec '... SITE_ASSISTANT_POSTGRES_TEST_URL ...' test-pg "$@"`;
- `package.json` `check`, plus the installation and Rybbit commands documented in
  `docs/setup.md`, invoke that wrapper.

The live `postgres` processes have already lost the runner, so their current
`cwd` is each cluster's data directory and not the project checkout. Their
environment still identifies the temporary cluster (`PGDATA`), the vanished
runner (`PG_GRANDPARENT_PID`), `PGSYSCONFDIR=/tmp/pg_virtualenv.<id>/postgresql-common`,
`PGLOCALEDIR=/usr/share/locale`, and `PWD=/`. The four processes with PPID 6903
are children of the user's systemd instance; the other eight have PPID 1. This
is consistent with a killed run: Debian `pg_virtualenv` has only shell `EXIT`,
`TERM`, and related traps, so SIGKILL skips cleanup; the PostgreSQL daemon then
detaches/reparents and remains.

## Current leftovers

All rows are PostgreSQL 18 `regress` clusters from the Site Assistant test
launcher. `connected` means external client backends excluding the inventory
query itself; all were **no**. `data` lists the databases and their reported
sizes; `disk` is the complete temporary data directory size.

| PID | PPID | age at snapshot | project | connected | data | disk |
|---:|---:|---:|---|---|---|---:|
| 87905 | 6903 | 55h 37m 41s | Site Assistant | no | postgres 7,990 kB; template1 7,822 kB | 40M |
| 208418 | 6903 | 55h 33m 45s | Site Assistant | no | postgres 7,958 kB; template1 7,822 kB | 40M |
| 220435 | 6903 | 55h 33m 34s | Site Assistant | no | postgres 7,958 kB; template1 7,822 kB | 40M |
| 422976 | 6903 | 55h 30m 41s | Site Assistant | no | postgres 7,966 kB; template1 7,822 kB | 40M |
| 2041065 | 1 | 51h 35m 04s | Site Assistant | no | postgres 8,382 kB; template1 7,822 kB | 40M |
| 3508956 | 1 | 50h 24m 24s | Site Assistant | no | postgres 8,446 kB; template1 7,822 kB | 41M |
| 3514357 | 1 | 50h 24m 04s | Site Assistant | no | postgres 8,446 kB; template1 7,822 kB | 41M |
| 3469867 | 1 | 46h 30m 59s | Site Assistant | no | postgres 7,742 kB; template1 7,822 kB | 40M |
| 2106648 | 1 | 24h 40m 42s | Site Assistant | no | postgres 10 MB; template1 7,822 kB | 43M |
| 2571914 | 1 | 24h 22m 17s | Site Assistant | no | postgres 7,742 kB; template1 7,822 kB | 40M |
| 4054525 | 1 | 23h 26m 20s | Site Assistant | no | postgres 27 MB; template1 7,822 kB | 76M |
| 1027209 | 1 | 22h 56m 55s | Site Assistant | no | autogram_test 7,585 kB; postgres 7,742 kB; template1 7,822 kB | 63M |

Ports, in PID order above: 5433, 5434, 5435, 5436, 5438, 5437,
5439, 5440, 5442, 5444, 5443, and 5445.

## Reproduction and repair

Using the original wrapper in an isolated reproduction:

1. start `pg_virtualenv ... sleep 120`;
2. kill the run with SIGKILL;
3. the new `postgres` remained alive with PPID 1 and its `/tmp/pg_virtualenv.*`
   directory remained.

That reproduction was then stopped and removed; the 12 rows above were not
touched.

The repaired wrapper starts `pg_virtualenv` under
`tools/run-pg-test.py` and `tools/pg-child-supervisor.sh`. Both the supervisor
and its child receive Linux `PR_SET_PDEATHSIG`; the child wrapper forwards
parent termination to the `pg_virtualenv` process group so its cleanup trap
runs even when the test run is killed. A default two-hour age limit is enforced
by `SITE_ASSISTANT_PG_MAX_AGE_SECONDS` (override for a deliberately longer
run). `tools/test-pg-lifecycle.sh` is the focused regression test: it kills the
run with SIGKILL and verifies that both the server process and its data
directory disappear.
