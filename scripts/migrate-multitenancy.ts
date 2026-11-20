#!/usr/bin/env tsx
/**
 * Rebuild a single-tenant database as a multi-tenant one.
 *
 *   npm run migrate:mt -- --email you@example.com          # dry run, verifies
 *   npm run migrate:mt -- --email you@example.com --apply  # swaps the file
 *
 * WHY A REBUILD AND NOT `drizzle-kit push`.
 *
 * Push would drop and recreate. Worse, two primary keys change meaning:
 * `categories.id` was the slug and `periods.id` was `YYYY-MM`, and both are now
 * surrogate UUIDs with the old value moved to `slug` / `key`. Four foreign keys
 * point at them. A column-add cannot express that; a copy with an explicit
 * remap can, and can be counted afterwards.
 *
 * The old file is never modified. A backup is taken, the new database is built
 * beside it, every table is counted against the source, and only then — and
 * only with --apply — do the files swap.
 */
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, renameSync, unlinkSync } from "node:fs";
import Database from "better-sqlite3";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1] ?? null;
};
const APPLY = argv.includes("--apply");
const SRC = arg("db") ?? process.env.KHIPU_DB ?? "./data/khipu.db";
const EMAIL = arg("email");
const NAME = arg("name");

if (!existsSync(SRC)) { console.error(`✗ no database at ${SRC}`); process.exit(1); }
if (!EMAIL) {
  console.error("usage: npm run migrate:mt -- --email <you@example.com> [--name <Name>] [--apply]");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const BACKUP = `${SRC}.pre-multitenancy-${stamp}`;
const NEXT = `${SRC}.migrating`;

/* ---------- 1. build an empty database at the current schema ---------- */

if (existsSync(NEXT)) unlinkSync(NEXT);
console.log(`Building a fresh schema at ${NEXT} …`);
execSync("npx drizzle-kit push --force", {
  stdio: "ignore",
  env: { ...process.env, KHIPU_DB: NEXT, NODE_ENV: "development" },
});

const db = new Database(NEXT);
db.pragma("foreign_keys = OFF");   // re-checked at the end, once everything is in
db.exec(`ATTACH DATABASE '${SRC.replace(/'/g, "''")}' AS old`);

const has = (table: string) =>
  !!db.prepare("SELECT 1 FROM old.sqlite_master WHERE type='table' AND name=?").get(table);
const count = (dbName: string, table: string) =>
  (db.prepare(`SELECT COUNT(*) n FROM ${dbName}.${table}`).get() as { n: number }).n;

/* ---------- 2. the user every existing row now belongs to ---------- */

const USER = crypto.randomUUID();
const problems: string[] = [];

db.transaction(() => {
  db.prepare("INSERT INTO main.users (id, auth0_sub, email, name, created_at) VALUES (?, NULL, ?, ?, ?)")
    .run(USER, EMAIL, NAME, Math.floor(Date.now() / 1000));

  /* ---------- 3. tables that only gain user_id ---------- */

  const plain: Record<string, string[]> = {
    accounts: ["id", "name", "institution", "kind", "currency", "interest_rate", "external_id", "active", "note"],
    balances: ["id", "account_id", "date", "balance"],
    holdings: ["id", "account_id", "name", "isin", "value", "shares", "cost_basis", "asset_class",
               "geography", "as_of", "market_value", "market_value_as_of", "symbol_hint", "market_value_source"],
    budgets: ["id", "category", "monthly"],
    goals: ["id", "name", "target", "current", "target_date", "note"],
    liabilities: ["id", "name", "kind", "principal", "rate", "monthly_payment", "end_date", "note"],
    pensions: ["id", "name", "kind", "current_value", "monthly_contribution", "projected_value",
               "retirement_date", "note"],
    real_estate: ["id", "name", "location", "status", "purchase_price", "current_value", "debt",
                  "monthly_rent", "monthly_costs", "monthly_cashflow", "irr", "completion_date", "note"],
    imports: ["id", "source", "account_id", "file_name", "rows_inserted", "rows_skipped",
              "period_from", "period_to", "ran_at", "note"],
    ai_calls: ["id", "task", "model", "prompt_tokens", "completion_tokens", "cost_usd", "item_count", "ran_at"],
    advice: ["id", "scope", "payload", "inputs_hash", "model", "cost_usd", "generated_at"],
    connections: ["id", "source_id", "label", "secret", "fingerprint", "status", "status_detail",
                  "last_tested_at", "last_synced_at", "created_at"],
    app_settings: ["key", "value"],
  };

  for (const [table, cols] of Object.entries(plain)) {
    if (!has(table)) continue;
    db.exec(
      `INSERT INTO main.${table} (user_id, ${cols.join(", ")}) ` +
      `SELECT '${USER}', ${cols.join(", ")} FROM old.${table}`,
    );
  }

  // accounts.source_key: the old id WAS `${sourceId}-${externalId}`, which is
  // exactly what the importer now computes. Carrying it over verbatim is what
  // keeps the next re-import matching existing rows instead of duplicating
  // every account. Rows that were seeded rather than imported get a harmless
  // value no adapter will ever produce.
  db.exec(`UPDATE main.accounts SET source_key = id`);

  /* ---------- 4. global market data — no owner, copied as-is ---------- */

  for (const table of ["prices", "splits", "fx_rates"]) {
    if (has(table)) db.exec(`INSERT INTO main.${table} SELECT * FROM old.${table}`);
  }

  const secCols = ["id", "isin", "name", "symbol", "currency", "provider", "asset_class",
                   "sector", "exchange", "resolved_at", "resolve_error"];
  db.exec(`INSERT INTO main.securities (${secCols.join(", ")}) SELECT ${secCols.join(", ")} FROM old.securities`);

  // A manual symbol was one person's correction to a shared row. It cannot
  // stay on `securities` now that the table is global — one user's "EUNL.DE"
  // would silently reprice everybody else's holding in the wrong currency.
  //
  // `manual_symbol` was a FLAG, not a symbol: the corrected value lived in
  // `symbol`. Carrying the flag across would write `0` as the ticker, and
  // `0 <> ''` is TRUE in SQLite, so a naive filter matches every row — the
  // first run of this script produced 118 overrides for a database with none.
  db.exec(
    `INSERT INTO main.security_overrides (user_id, security_id, symbol, set_at) ` +
    `SELECT '${USER}', id, symbol, resolved_at FROM old.securities ` +
    `WHERE manual_symbol = 1 AND symbol IS NOT NULL AND TRIM(symbol) <> ''`,
  );

  /* ---------- 5. meta: keyed on the user now, not on id = 1 ---------- */

  const metaCols = ["currency", "residence", "marginal_rate",
                    "marginal_rate_source", "tax_inputs", "preferences", "tax_notes", "updated_at"];
  db.exec(
    `INSERT INTO main.meta (user_id, ${metaCols.join(", ")}) ` +
    `SELECT '${USER}', ${metaCols.join(", ")} FROM old.meta LIMIT 1`,
  );
  if (count("old", "meta") > 1) problems.push(`old.meta had ${count("old", "meta")} rows; kept the first`);

  /* ---------- 6. the two tables whose primary key changed meaning ---------- */

  const catMap = new Map<string, string>();
  for (const c of db.prepare("SELECT id, name, bucket, sort_order FROM old.categories").all() as
       { id: string; name: string; bucket: string; sort_order: number }[]) {
    const id = crypto.randomUUID();
    catMap.set(c.id, id);
    db.prepare("INSERT INTO main.categories (id, user_id, slug, name, bucket, sort_order) VALUES (?,?,?,?,?,?)")
      .run(id, USER, c.id, c.name, c.bucket, c.sort_order);
  }

  const perMap = new Map<string, string>();
  const perCols = ["label", "short_label", "start_date", "end_date", "coverage", "coverage_note",
                   "note", "net_income", "source", "is_derived", "covers_sources"];
  for (const p of db.prepare(`SELECT id, ${perCols.join(", ")} FROM old.periods`).all() as
       Record<string, unknown>[]) {
    const id = crypto.randomUUID();
    perMap.set(p.id as string, id);
    db.prepare(
      `INSERT INTO main.periods (id, user_id, key, ${perCols.join(", ")}) ` +
      `VALUES (?,?,?,${perCols.map(() => "?").join(",")})`,
    ).run(id, USER, p.id, ...perCols.map((c) => p[c]));
  }

  /* Anything pointing at those two ids has to be remapped, not copied. A miss
     here does not error — it writes a NULL category or an orphan period line —
     so every one is counted and reported below. */
  const remap = (map: Map<string, string>, v: unknown, what: string) => {
    if (v === null || v === undefined) return null;
    const hit = map.get(v as string);
    if (!hit) problems.push(`${what}: no row for "${String(v)}"`);
    return hit ?? null;
  };

  const txCols = ["id", "account_id", "date", "amount", "currency", "description", "counterparty",
                  "external_id", "is_internal", "security_id", "quantity", "price_per_share",
                  "rule_id", "manual_category", "note", "imported_at"];
  const insTx = db.prepare(
    `INSERT INTO main.transactions (user_id, category_id, ${txCols.join(", ")}) ` +
    `VALUES (?,?,${txCols.map(() => "?").join(",")})`,
  );
  for (const t of db.prepare(`SELECT category_id, ${txCols.join(", ")} FROM old.transactions`).all() as
       Record<string, unknown>[]) {
    insTx.run(USER, remap(catMap, t.category_id, "transactions.category_id"), ...txCols.map((c) => t[c]));
  }

  const ruleCols = ["id", "pattern", "match_field", "marks_internal", "account_id", "priority", "note"];
  const insRule = db.prepare(
    `INSERT INTO main.rules (user_id, category_id, ${ruleCols.join(", ")}) ` +
    `VALUES (?,?,${ruleCols.map(() => "?").join(",")})`,
  );
  for (const r of db.prepare(`SELECT category_id, ${ruleCols.join(", ")} FROM old.rules`).all() as
       Record<string, unknown>[]) {
    insRule.run(USER, remap(catMap, r.category_id, "rules.category_id"), ...ruleCols.map((c) => r[c]));
  }

  const lineCols = ["id", "category", "bucket", "amount", "note"];
  const insLine = db.prepare(
    `INSERT INTO main.period_lines (user_id, period_id, ${lineCols.join(", ")}) ` +
    `VALUES (?,?,${lineCols.map(() => "?").join(",")})`,
  );
  for (const l of db.prepare(`SELECT period_id, ${lineCols.join(", ")} FROM old.period_lines`).all() as
       Record<string, unknown>[]) {
    insLine.run(USER, remap(perMap, l.period_id, "period_lines.period_id"), ...lineCols.map((c) => l[c]));
  }

  const offCols = ["id", "label", "amount", "date", "note"];
  const insOff = db.prepare(
    `INSERT INTO main.one_offs (user_id, period_id, ${offCols.join(", ")}) ` +
    `VALUES (?,?,${offCols.map(() => "?").join(",")})`,
  );
  for (const o of db.prepare(`SELECT period_id, ${offCols.join(", ")} FROM old.one_offs`).all() as
       Record<string, unknown>[]) {
    insOff.run(USER, remap(perMap, o.period_id, "one_offs.period_id"), ...offCols.map((c) => o[c]));
  }
})();

/* ---------- 7. verify before anything is swapped ---------- */

console.log(`\n  user ${USER}  ${EMAIL}\n`);
const tables = (db.prepare(
  "SELECT name FROM old.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
).all() as { name: string }[]).map((t) => t.name);

let mismatched = 0;
for (const t of tables) {
  const before = count("old", t);
  const after = count("main", t);
  const ok = before === after;
  if (!ok) mismatched++;
  console.log(`  ${ok ? "✓" : "✗"} ${t.padEnd(18)} ${String(before).padStart(6)} → ${String(after).padStart(6)}`);
}
const overrides = count("main", "security_overrides");
console.log(`  + security_overrides  ${overrides} (from securities.manual_symbol)`);

const fk = db.pragma("foreign_key_check") as unknown[];
if (fk.length) {
  problems.push(`${fk.length} foreign key violations`);
  console.log("\n  foreign key violations:", JSON.stringify(fk.slice(0, 5)));
}

// The scoping column is the whole point. An unscoped row would read as missing
// data rather than as an error, so check every table rather than trusting the
// inserts above.
for (const t of tables) {
  const cols = (db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[])
    .map((c) => c.name);
  if (!cols.includes("user_id")) continue;
  const orphans = (db.prepare(`SELECT COUNT(*) n FROM main.${t} WHERE user_id IS NOT ?`).get(USER) as { n: number }).n;
  if (orphans) problems.push(`${t}: ${orphans} rows not scoped to the user`);
}

db.close();

if (problems.length) {
  console.log("\n  problems:");
  for (const p of problems) console.log(`    ! ${p}`);
}

if (mismatched || problems.length) {
  console.log(`\n✗ not applying. The candidate is at ${NEXT} — inspect it, then delete it.\n`);
  process.exit(1);
}

if (!APPLY) {
  console.log(`\n✓ dry run clean. Re-run with --apply to swap.\n  candidate: ${NEXT}\n`);
  process.exit(0);
}

copyFileSync(SRC, BACKUP);
renameSync(NEXT, SRC);
for (const suffix of ["-wal", "-shm"]) {
  if (existsSync(SRC + suffix)) unlinkSync(SRC + suffix);
}
console.log(`\n✓ migrated. Backup: ${BACKUP}\n`);
