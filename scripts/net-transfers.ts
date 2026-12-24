/**
 * Re-run cross-account transfer matching over transactions already imported.
 *
 * `netTransfers` normally runs at the end of an import, which is fine while the
 * matching rules never change. When they DO change — as when broker cash
 * accounts stopped being treated as ordinary current accounts — every row
 * imported under the old rules keeps the old verdict, and the only way to see
 * the fix is to re-import everything. That is not an option for a CSV source
 * whose export window has moved on.
 *
 * Dry run by default. It prints what would change, grouped, before anything is
 * written; `--apply` commits.
 *
 *   npx tsx scripts/net-transfers.ts                 # show me
 *   npx tsx scripts/net-transfers.ts --apply         # do it
 */
import "dotenv/config";
import { scriptScope, systemCtx } from "./_scope";
import { applyTransferNetting, reviewTransfers } from "@/services/transactions";

const { scope, rest } = await scriptScope();
const ctx = systemCtx(scope);
const apply = rest.includes("--apply");

const { report, orphans, ownName } = await reviewTransfers(ctx);
const pending = report.netted.filter((p) => !p.alreadyNetted);

const money = (n: number, currency: string) =>
  n.toLocaleString("en-IE", { style: "currency", currency, maximumFractionDigits: 0 });
const eur = (n: number) => money(n, "EUR");

console.log(`\n${report.netted.length} corroborated pairs, ${pending.length} not yet applied.`);

if (pending.length) {
  console.log("\nWould change:");
  for (const p of pending) {
    // The distinction that matters: an investment destination leaves the
    // OUTFLOW countable, so it still shows up in cashflow as saving.
    const verdict = p.toInvestment
      ? "→ investment (outflow stays visible as saving)"
      : "→ internal (both sides netted away)";
    console.log(`  ${p.date}  ${money(p.amount, p.currency).padStart(10)}  ${p.from} → ${p.to}  ${verdict}`);
    console.log(`             because ${p.reason}`);
  }
}

if (report.unconfirmed.length) {
  console.log(`\n${report.unconfirmed.length} pairs may be transfers but could not be confirmed.`);
  console.log("LEFT ALONE — inventing a transfer deletes real spending:");
  for (const p of report.unconfirmed.slice(0, 10)) {
    console.log(`  ${p.date}  ${money(p.amount, p.currency).padStart(10)}  ${p.from} → ${p.to}`);
    console.log(`             ${p.reason}`);
  }
  if (report.unconfirmed.length > 10) {
    console.log(`  … and ${report.unconfirmed.length - 10} more`);
  }
}

/* Rows flagged internal BY HAND that no inflow corroborates: marking a payment
   "internal" removes it from cashflow, which is wrong for money that left for an
   account the app cannot see. Surfaced by `reviewTransfers`, never auto-corrected —
   the flag was a deliberate human act. */
if (orphans.length) {
  const total = orphans.reduce((n, o) => n + -o.amount, 0);
  console.log(`\n⚠ ${orphans.length} rows totalling ${eur(total)} are marked internal BY HAND`);
  console.log("  with no matching inflow anywhere. If that money left for an account this app");
  console.log("  cannot see, it is not internal — it is gone, and cashflow is understating it.");
  for (const o of orphans.slice(0, 15)) {
    console.log(`  ${o.date}  ${eur(-o.amount).padStart(10)}  ${o.who} (${o.account})`);
  }
  if (orphans.length > 15) console.log(`  … and ${orphans.length - 15} more`);
}

/* Legs naming the owner with no partner: declared gaps, flagged `own_name` by
   netting and named on the screens that print a savings rate. Not "gone". */
if (ownName.length) {
  const flagged = ownName.filter((l) => l.flagged).length;
  console.log(`\n${ownName.length} legs name the owner with no partner (${flagged} already flagged own_name):`);
  for (const l of ownName.slice(0, 15)) {
    console.log(`  ${l.date}  ${eur(l.amount).padStart(10)}  ${l.counterparty} (${l.account})`);
  }
  if (ownName.length > 15) console.log(`  … and ${ownName.length - 15} more`);
}

if (!apply) {
  console.log("\nDry run. Re-run with --apply to write.\n");
  process.exit(0);
}

const result = await applyTransferNetting(ctx);
console.log(`\nApplied. ${result.changed} pairs changed, ${result.ownName} own-name legs flagged, ${result.cleared} stale flags cleared.\n`);
console.log(`${result.internalNow} transactions are now marked internal.\n`);
