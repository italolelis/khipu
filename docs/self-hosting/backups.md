# Backups

A backup of Khipu is two things kept together: **the database** and **the
encryption key**. The database holds your whole financial history; the key
decrypts the bank and broker connections stored in it. Restore one without the
other and you have either nothing readable or a history you must reconnect every
source to.

Take a snapshot before every upgrade and before any risky change: a migration, a
bulk edit, a rules rewrite. It is the only undo there is.

**A dump is every row, in the clear.** Keep it off shared storage, encrypt it
before it leaves the machine, and delete temporary copies when you are done.

## Postgres (the production path)

### Snapshot and restore

Back up with `pg_dump` in custom format (`-Fc`), which is compressed, carries the
sequence state, and lets `pg_restore` restore selectively. The app image is
distroless and has no `pg_dump`, so the dump runs from the Postgres container
beside it, which is the same major version as the server by construction.

```bash
# Where the example compose file lives; adjust -f for your own setup.
C="docker compose -f deploy/compose.yaml"

# 1. Snapshot. The dump goes to stdout, so it lands wherever the redirect says.
$C exec -T postgres pg_dump -U khipu -d khipu -Fc --no-owner > khipu-$(date +%F).dump

# 2. Restore into a FRESH, empty database, never over the live one.
$C exec -T postgres psql -U khipu -d postgres -c 'CREATE DATABASE khipu_restored'
$C exec -T postgres pg_restore -U khipu -d khipu_restored --no-owner --exit-on-error \
  < khipu-2026-01-01.dump
```

**Restore beside the live database, then decide.** Pointing the app at
`khipu_restored` (or renaming it into place while the app is stopped) is the
rollback. Restoring on top of a populated database merges two histories, which is
the accident this procedure exists to avoid.

If your database is not in Compose, run the same `pg_dump` and `pg_restore` from
a throwaway `postgres:<same major>` container that can reach it, passing the
password in the environment (`-e PGPASSWORD`), not on the command line.

### Check the restore

```bash
npm run verify:snapshot -- --source khipu --restore khipu_restored
```

This compares two databases on the server the environment names (the decomposed
`DATABASE_HOST`, `DATABASE_NAME`, `DATABASE_USERNAME`, `DATABASE_PASSWORD_FILE`
form, not `DATABASE_DSN`): row counts for **every** table in both directions, and
**every sequence's next id**, including that it sits above the highest id the
restore holds. It reads counts and ids, never a row, writes nothing, and exits
non-zero on any disagreement.

The sequence half is the point. A restore that kept every row and lost the
sequence state passes every other check and fails on the first insert into that
table. The verifier needs a checkout and a route to the database; the example
compose file publishes no database port, so add a temporary
`ports: ["127.0.0.1:5432:5432"]` to the `postgres` service for the check, or run
it from a host on the same network.

After a risky change the habit is: snapshot, change, restore the snapshot into a
scratch database, verify the *live* database against it, and read the
differences. They should be exactly the change you meant to make.

## SQLite (local use and development)

The database is one file, `data/khipu.db` (or wherever `KHIPU_DB` points), and it
runs in WAL mode. **Never back it up with `cp`.** A plain copy takes only what has
been checkpointed and silently leaves recent writes behind in `khipu.db-wal`; copies
taken this way have turned out hundreds of rows short, and that was discovered only
when someone tried to restore from them.

Use `VACUUM INTO`, which is transactional, includes the WAL, and writes a compacted
single file:

```bash
sqlite3 data/khipu.db "VACUUM INTO 'khipu-$(date +%F).db'"
```

`VACUUM INTO` refuses to overwrite an existing file, which is the behaviour you want
from a backup command.

### Before a schema change or a bulk edit

1. Back up with `VACUUM INTO`.
2. Rehearse the change on that copy: point `KHIPU_DB` at it and run the change there.
3. **Count the rows before and after, per table, and restore if any shrank.** Compare
   `SELECT COUNT(*)` for each table programmatically; "the app looks fine" is not a
   check, because the failure mode is silent by nature.
4. Only then touch the real database, and run any bulk `UPDATE` or `DELETE` as a
   `SELECT` first to see exactly which rows match.

`npm run db:push` does the first three steps for you and refuses `--force`; use it
rather than calling `drizzle-kit` directly. The reason for each rule is that a
migration once recreated a table, carried none of its rows across, and printed
"Changes applied" with exit code 0.

## The key and the other state

Postgres holds the history. Everything else lives in the app's `/app/data` volume:

| File | What it is | If you lose it |
|---|---|---|
| `.keyfile` | The master key for stored connection credentials (unless you set `KHIPU_KEY` instead) | The history restores, but every stored connection has to be entered again |
| `bunq-context.json` | The bunq session: keypair, installation token, device registration | Khipu registers a new bunq device, which bunq rate-limits |

Back the volume up with the database, to a place of equal care:

```bash
# `docker volume ls` shows the real name; Compose prefixes it with the project name.
docker run --rm -v deploy_khipu-data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/khipu-data-$(date +%F).tgz -C /data .
```

If you inject the key as `KHIPU_KEY` from a secret store, the store is the backup,
and the volume holds only the bunq file. Read [Encryption](encryption.md) for what
the key protects against and, as importantly, what it does not.
