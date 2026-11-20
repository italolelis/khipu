# data/

Everything in this folder except this README is gitignored, so real figures
cannot reach git even by accident.

What lives here:

| File | What it is |
|---|---|
| `khipu.db` | The SQLite database (the default adapter). All your accounts, transactions, holdings and prices. Absent when `DATABASE_ADAPTER=postgres`. |
| `.keyfile` | 0600 key used to encrypt stored credentials, when no key is set in the environment. |
| `*-context.json` | Per-adapter session state, e.g. an API keypair a bank requires. |

Nothing here is meant to be edited by hand. Data arrives through **Settings →
Integrations**: connect an API source, or upload a CSV or OFX export.

To move a **SQLite** installation, copy this whole folder — the database and its
key belong together. Losing `.keyfile` means re-entering credentials; the
financial data itself is unaffected.

That is true of SQLite only. On **Postgres** the history is in the database
server and this folder holds none of it, so copying the folder moves the key and
nothing else. What moves a Postgres installation is a snapshot of the database
(`pg_dump` / `pg_restore`, [`docs/self-hosting/backups.md`](../docs/self-hosting/backups.md) § Snapshot and
restore) *plus* the key, backed up separately.
