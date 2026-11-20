#!/usr/bin/env tsx
/**
 * Market data.
 *
 *   npm run prices                  # resolve, fetch, revalue — the usual run
 *   npm run prices -- list          # what each security resolved to
 *   npm run prices -- set <id> <sym>  # override a bad mapping, e.g. IE00B4L5Y983 EUNL.DE
 *   npm run prices -- from 2019-01-01
 */
import { scriptScope, systemCtx } from "./_scope";
import { OperationRefused } from "@/services/operation";
import { getSecurities, setSecuritySymbol, syncPricesNow } from "@/services/prices";

const { scope, rest: argv } = await scriptScope();
const ctx = systemCtx(scope);
const [cmd, ...rest] = argv;

if (cmd === "list") {
  const { securities: rows } = await getSecurities(ctx);
  console.log(`\n  ${rows.length} securities\n`);
  for (const r of rows) {
    const sym = (r.symbol ?? "—").padEnd(12);
    const px = r.lastPrice != null ? `${r.lastPrice.toFixed(2)} ${r.currency}` : "no price";
    console.log(
      `  ${sym} ${String(px).padStart(14)}  ${String(r.priceDays).padStart(5)}d  ` +
      `${(r.exchange ?? "").padEnd(10).slice(0, 10)} ${r.manualSymbol ? "[manual] " : ""}${r.name}` +
      (r.resolveError ? `\n      ! ${r.resolveError}` : ""),
    );
  }
  console.log();
} else if (cmd === "set") {
  const [id, symbol] = rest;
  if (!id) {
    console.error('usage: npm run prices -- set <securityId> <symbol|->');
    process.exit(1);
  }
  try {
    const r = await setSecuritySymbol(ctx, { id, symbol: symbol === "-" ? null : symbol! });
    console.log(`✓ ${r.message}`);
  } catch (e) {
    if (!(e instanceof OperationRefused)) throw e;
    console.log(`✗ ${e.message}`);
  }
} else {
  const from = cmd === "from" ? rest[0] : undefined;
  /* THROUGH `requestPriceSync`, A JOB ON THE SAME SINGLE FLIGHT AS THE APP'S
     REFRESH: the pull is minutes of network and stays out of a transaction.
     Awaited to its end because a terminal is what is waiting. */
  let r;
  try {
    r = await syncPricesNow(ctx, { from });
  } catch (e) {
    if (!(e instanceof OperationRefused)) throw e;
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
  console.log(
    `✓ ${r.securities} securities · ${r.resolved} newly resolved · ` +
    `${r.pricesWritten} price rows · ${r.fxWritten} fx rows · ${r.holdingsValued} holdings revalued`,
  );
  for (const u of r.unresolved) console.log(`  ! unresolved: ${u.name} (${u.isin ?? "no ISIN"}) — ${u.reason}`);
  for (const w of r.warnings) console.log(`  ! ${w}`);
  for (const c of r.conflicts) {
    console.log(
      `  ⚠ ${c.name}: kept your manual EUR ${c.manual.toFixed(2)}; the feed computes ` +
      `EUR ${c.computed.toFixed(2)} from ${c.recordedShares.toFixed(4)} shares at ` +
      `${c.price.toFixed(2)} on ${c.date}. Your figure implies ` +
      `${c.impliedShares.toFixed(4)} shares — the recorded share count is probably from a ` +
      `partial export.`,
    );
  }
}
