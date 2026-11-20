/**
 * The one-off upgrade for internal flags that predate `internal_reason` (ADR-0026).
 *
 * Migration 000017 left every row that was already internal with no author. This
 * attributes the flags it can prove (a hand-set one, from the audit log; an
 * adapter's or a Rule's, from the stored row), clears the rest, rebuilds transfer
 * netting under the current guards and re-runs the rules once. Figures move, once,
 * for the user it runs against; read the counts before `--apply`.
 *
 * Dry run by default: the Operation runs in full, in a transaction that is rolled
 * back, and prints what it WOULD change. Counts only, never amounts. A second
 * `--apply` finds nothing to do and writes nothing, so it is safe to repeat.
 *
 *   npx tsx scripts/rebuild-internal-flags.ts                     # show me
 *   npx tsx scripts/rebuild-internal-flags.ts --apply             # do it
 *   npx tsx scripts/rebuild-internal-flags.ts --user <id|email>   # with several users
 *
 * Rehearse on a copy first, always (a SQLite database; `VACUUM INTO`, not `cp`):
 *
 *   sqlite3 data/khipu.db "VACUUM INTO '.tmp/rehearse.db'"
 *   KHIPU_DB=.tmp/rehearse.db npx tsx scripts/rebuild-internal-flags.ts --apply
 *
 * On Postgres, restore a `pg_dump` into a FRESH database and point the environment
 * at it (`docs/self-hosting/backups.md` § Snapshot and restore).
 */
import "dotenv/config";
import { scriptScope, systemCtx } from "./_scope";
import { rebuildInternalFlags } from "@/services/transactions";

const { scope, rest } = await scriptScope();
const ctx = systemCtx(scope);
const apply = rest.includes("--apply");

const n = await rebuildInternalFlags(ctx, undefined, { dryRun: !apply });

console.log(`\n${apply ? "Applied" : "Dry run — would change"}:`);
console.log(`  ${n.attributed} internal flags given an author (manual, adapter or rule)`);
console.log(`  ${n.cleared} flags cleared (no author could be proved, or netting no longer holds)`);
console.log(`  ${n.renetted} transfer pairs and own-name legs rebuilt`);
console.log(`  ${n.recategorised} transactions re-filed by the rules\n`);
if (!apply) console.log("Re-run with --apply to write.\n");
