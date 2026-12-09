#!/usr/bin/env tsx
/* ---------------------------------------------------------------------------
   RE-KEY BUNQ'S ACCOUNTS ON THEIR IBAN, ONCE (#84, ADR-0015).

   An account belongs to its Source and is keyed on its IBAN wherever the bank
   states one (`src/lib/sources/importer.ts` § AN ACCOUNT BELONGS TO ITS SOURCE).
   bunq's accounts were keyed `bunq-<monetary account id>`, bunq's own id, which
   no Aggregator can supply. This moves each one to `bunq-<IBAN>`. Only
   `accounts.source_key` (and `external_id`, normalised) change: transactions,
   balances and holdings hang off the account's surrogate id, which stays.

   NOT NEEDED FOR CORRECTNESS, AND THAT IS DELIBERATE. The importer already finds
   an account keyed the old way by its IBAN, so nothing duplicates whether or not
   this has run. What this buys is a key that says what the account is, so that
   lookup stops being the one that answers.

   WHAT IT REFUSES, PER ACCOUNT, AND REPORTS:
     · an account with no IBAN in `external_id` (bunq states one for every
       account it serves; one without stays on bunq's id, as the ADR says);
     · an account whose IBAN key is already taken in the same scope. That is a
       duplicate made by a second Route before this ran; merging two accounts and
       their rows is a decision, not a re-key, so it is named and left alone.

   AND WHAT IT REFUSES OUTRIGHT:
     · any database in a `data/` directory, or any file named `khipu.db`,
       unless `--real-database` is passed. Rehearse on
       a copy first, always (AGENTS.md § Schema changes, rules 2–4):
           sqlite3 data/khipu.db "VACUUM INTO '.tmp/rekey.db'"
           npx tsx scripts/rekey-bunq-accounts.ts --db .tmp/rekey.db
       With `--real-database` it takes a `VACUUM INTO` backup first.
     · Postgres. This is a raw SQLite tool; on Postgres the importer's IBAN
       lookup already keeps one account per IBAN, so nothing is wrong there.
     · a run in which any table lost a row. It only updates, so a shrinking
       table means something is badly wrong: the transaction is rolled back.

   `--dry-run` reports what would change and changes nothing. Idempotent: a
   second run finds nothing to move. It prints counts and masked endings only,
   never an IBAN, a name or a figure.

   A STORAGE TOOL (`scripts/storage-tools.ts`): it rewrites a key the schema
   owns, beneath every Operation, the way the hand-written migrations do.
--------------------------------------------------------------------------- */
import { existsSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const SOURCE = "bunq";

/** What the planner needs of an account row. */
export type AccountKeyRow = {
  id: string; userId: string; institution: string | null;
  sourceKey: string | null; externalId: string | null;
};

export type Move = { id: string; userId: string; from: string; to: string; iban: string };
export type Refusal = { id: string; reason: "no-iban" | "key-taken" };

/** An IBAN as the importer compares it: no spaces, upper case. Null when it is not one. */
export function ibanOf(value: string | null): string | null {
  const flat = (value ?? "").replace(/\s+/g, "").toUpperCase();
  /* Two letters, two check digits, then the account: the shape of every IBAN.
     bunq's own ids are digits, so they can never pass for one. */
  return /^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(flat) ? flat : null;
}

/**
 * Which bunq accounts move, and which are refused. Pure, so it is tested
 * without a database; the script applies it in one transaction.
 */
export function planRekey(rows: readonly AccountKeyRow[]): { moves: Move[]; refused: Refusal[] } {
  const taken = new Set(rows.map((r) => `${r.userId}\n${r.sourceKey}`));
  const moves: Move[] = [];
  const refused: Refusal[] = [];
  for (const r of rows) {
    if (r.institution !== SOURCE || !r.sourceKey?.startsWith(`${SOURCE}-`)) continue;
    const iban = ibanOf(r.externalId);
    if (!iban) { refused.push({ id: r.id, reason: "no-iban" }); continue; }
    const to = `${SOURCE}-${iban}`;
    if (r.sourceKey === to) continue;   // already keyed on its IBAN
    if (taken.has(`${r.userId}\n${to}`)) { refused.push({ id: r.id, reason: "key-taken" }); continue; }
    taken.add(`${r.userId}\n${to}`);
    moves.push({ id: r.id, userId: r.userId, from: r.sourceKey, to, iban });
  }
  return { moves, refused };
}

/**
 * True when `path` may be a real database: anything inside a directory named
 * `data`, or any file called `khipu.db`, wherever it is. Not just this
 * checkout's `data/`: a worktree run against the main checkout's file is the
 * same file. A copy made for a rehearsal is named something else.
 */
export function isRealData(path: string, cwd = process.cwd()): boolean {
  const parts = resolve(cwd, path).split(sep);
  return parts.slice(0, -1).includes("data") || parts.at(-1) === "khipu.db";
}

const masked = (iban: string) => `…${iban.slice(-4)}`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(name);
  const value = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };

  if ((process.env.DATABASE_ADAPTER ?? "sqlite") !== "sqlite") {
    console.error("Refusing: this is a SQLite tool. On Postgres the importer's IBAN lookup already keeps one account per IBAN.");
    process.exit(1);
  }
  const path = value("--db") || process.env.KHIPU_DB || "data/khipu.db";
  /* Refused before the file is even looked at. */
  const real = isRealData(path);
  if (real && !flag("--real-database")) {
    console.error(
      `Refusing ${path}: it may be the real database (a data/ directory, or named khipu.db). Rehearse on a copy first:\n`
      + `  sqlite3 ${path} "VACUUM INTO '.tmp/rekey.db'"\n`
      + "  npx tsx scripts/rekey-bunq-accounts.ts --db .tmp/rekey.db\n"
      + "Pass --real-database only once the rehearsal's counts are right.",
    );
    process.exit(1);
  }
  if (!existsSync(path)) {
    console.error(`No database at ${path}.`);
    process.exit(1);
  }
  const dryRun = flag("--dry-run");

  /* Imported here, not at the top: the planner above is imported by a test that
     must not load a native driver it does not use. */
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(path);

  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>).map((r) => r.name);
  const census = () => Object.fromEntries(tables.map((t) =>
    [t, (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n]));

  const before = census();
  const rows = db.prepare(
    `SELECT id, user_id AS userId, institution, source_key AS sourceKey, external_id AS externalId
       FROM accounts WHERE institution = ?`,
  ).all(SOURCE) as AccountKeyRow[];
  const { moves, refused } = planRekey(rows);

  console.log(`Database: ${path}${dryRun ? " (dry run)" : ""}`);
  console.log(`bunq accounts: ${rows.length} · to re-key: ${moves.length} · refused: ${refused.length}`);
  for (const m of moves) console.log(`  re-key ${m.id} → bunq-${masked(m.iban)}`);
  for (const r of refused) {
    console.log(`  refused ${r.id}: ${r.reason === "no-iban"
      ? "no IBAN stated, keeps bunq's id"
      : "its IBAN key is already taken by another account in this scope (a duplicate to merge by hand)"}`);
  }

  if (!dryRun && moves.length) {
    if (real) {
      mkdirSync(".tmp", { recursive: true });
      const backup = `.tmp/khipu-before-rekey-${Date.now()}.db`;
      db.prepare("VACUUM INTO ?").run(backup);
      console.log(`Backup: ${backup}`);
    }
    const update = db.prepare(
      "UPDATE accounts SET source_key = ?, external_id = ? WHERE id = ? AND user_id = ? AND source_key = ?",
    );
    db.transaction(() => {
      for (const m of moves) {
        const changed = update.run(m.to, m.iban, m.id, m.userId, m.from).changes;
        if (changed !== 1) throw new Error(`Account ${m.id} changed under the run; nothing was written.`);
      }
      const now = census();
      const lost = tables.filter((t) => (now[t] ?? -1) < before[t]!);
      if (lost.length) throw new Error(`Rows were lost in ${lost.join(", ")}; nothing was written.`);
    })();
  }

  const after = census();
  console.log("\nRows per table, before → after:");
  for (const t of tables) {
    const mark = after[t] === before[t] ? "" : "   CHANGED";
    console.log(`  ${t.padEnd(32)} ${String(before[t]).padStart(8)} → ${String(after[t]).padStart(8)}${mark}`);
  }
  db.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
