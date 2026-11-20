import { getFinanceData } from "@/db/queries";
import { portfolioHoldings } from "@/lib/selectors";
import { analyseDividends } from "@/lib/dividends";
import { analysePortfolio, inferAssetClass, inferGeography } from "@/lib/portfolio";
import { getProfile, profileBrief } from "@/lib/profile";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   The portfolio table the model reads, built once and used twice.

   IT LIVED IN `app/ai/actions.ts`, WHICH IS A `"use server"` MODULE, and that
   was fine while the only caller was a server action in the same file. The
   portfolio review folded into the advice call, so `lib/ai/advice.ts` needs it
   too — and a library importing a file whose every export is a POST endpoint is
   how a server action ends up reachable from somewhere nobody meant it to be.

   BOTH CALLERS MUST GET THE SAME STRING. `previewPortfolioSnapshot` is what the
   settings page prints under "this is what would be sent", so a second builder
   drifting from this one would make that disclosure a lie about the app rather
   than a description of it. One function, two callers, no copy.
--------------------------------------------------------------------------- */

/**
 * The portfolio brief.
 *
 * Every figure here is already computed. The model's job is to read a finished
 * table and say what it means — not to derive anything, because a derived
 * number from a language model cannot be trusted and cannot be audited.
 */
export async function portfolioSnapshot(scope: Scope): Promise<string> {
  const d = await getFinanceData(scope);
  const a = analysePortfolio(portfolioHoldings(d));
  // `analyseDividends` is async since the parallel batch that migrates
  // `src/lib/dividends.ts` onto the port — not this one, so its own logic is
  // untouched here.
  const div = await analyseDividends(scope, a.total);
  // Label figures with the user's ACTUAL reporting currency. Hardcoding "EUR"
  // meant a dollar portfolio was described to the model in euros — the model
  // then reasoned, correctly, about the wrong numbers.
  const ccy = d.meta.currency ?? "EUR";
  const eur = (n: number) => `${ccy} ${Math.round(n).toLocaleString("en-US")}`;
  const p1 = (n: number) => `${n.toFixed(1)}%`;

  const lines: string[] = [
    `PORTFOLIO — ${a.positions.length} positions, total ${eur(a.total)}.`,
    `Market prices cover ${p1(a.pricedCoverage)} of the value (${a.pricedCount} of ${a.positions.length} positions).`,
    a.gain !== undefined
      ? `Unrealised ${eur(a.gain)} (${p1(a.gainPct ?? 0)}) against a cost base of ${eur(a.costTotal)}` +
        (a.gainExcludes.length
          ? `, EXCLUDING ${a.gainExcludes.join(", ")} (cost not derivable from the imported history — ` +
            `do not infer a gain for them).`
          : `.`)
      : `Return is NOT computed: the portfolio is not fully priced, and some cost bases were ` +
        `reconstructed from partial broker exports, so any gain figure would be unreliable. ` +
        `Do not infer one.`,
    ``,
    `CONCENTRATION: largest ${p1(a.concentration.top1)}, top 3 ${p1(a.concentration.top3)}, ` +
      `top 5 ${p1(a.concentration.top5)}, Herfindahl ${a.concentration.herfindahl} ` +
      `(10000 = one holding, under 1500 = well spread).`,
    ``,
    `POSITIONS (name | ISIN | value | share | class | geography | priced):`,
    ...a.positions.map((p) =>
      `  ${p.name} | ${p.isin ?? "no ISIN"} | ${eur(p.effective)} | ${p1(p.weight)} | ` +
      `${inferAssetClass(p)} | ${inferGeography(p)} | ${p.priced ? "market price" : "COST BASIS ONLY"}`),
    ``,
    `BY ASSET CLASS: ${a.byAssetClass.map((g) => `${g.label} ${p1(g.weight)}`).join(", ")}`,
    `BY GEOGRAPHY: ${a.byGeography.map((g) => `${g.label} ${p1(g.weight)}`).join(", ")}`,
  ];

  if (a.duplicates.length) {
    lines.push(``, `SAME ISIN AT MORE THAN ONE BROKER:`);
    for (const dup of a.duplicates) {
      lines.push(`  ${dup.name} (${dup.isin}) ${eur(dup.value)} = ${p1(dup.weight)}, held at ${dup.accounts.join(" and ")}`);
    }
  }
  if (a.overlaps.length) {
    lines.push(``, `OVERLAPPING EXPOSURE (same underlying risk, different wrappers):`);
    for (const o of a.overlaps) {
      lines.push(`  ${o.theme}: ${eur(o.value)} = ${p1(o.weight)} across ${o.names.join(", ")}`);
    }
  }

  const open = div.payers.filter((p) => p.open);
  const closed = div.payers.filter((p) => !p.open);
  lines.push(
    ``,
    `DIVIDENDS — ${eur(div.totalReceived)} received in total, ${eur(div.trailing12)} in the ` +
    `last twelve months, ${eur(div.projected12)} projected for the next twelve ` +
    `(${div.yieldOnValue !== undefined ? p1(div.yieldOnValue) : "?"} yield on current value).`,
    `The projection uses the MEDIAN of recent payments per payer and excludes sold positions, ` +
    `so it is deliberately lower than the trailing figure where holdings have changed.`,
  );
  if (open.length) {
    lines.push(`  Still paying: ${open.slice(0, 12).map((p) =>
      `${p.name} ${eur(p.recentAverage)} ${p.cadence}`).join("; ")}`);
  }
  if (closed.length) {
    lines.push(
      `  ${closed.length} former payers are sold and contribute nothing forward, though they ` +
      `account for ${eur(closed.reduce((s, p) => s + p.total, 0))} of the total received: ` +
      `${closed.slice(0, 8).map((p) => p.name).join(", ")}.`);
  }

  const cash = d.accounts.filter((x) => x.kind === "checking" || x.kind === "savings" || x.kind === "cash");
  if (cash.length) {
    lines.push(
      ``,
      `CASH ALONGSIDE: ${cash.map((x) => `${x.name} ${eur(x.balance)} @ ${x.interestRate ?? "?"}%`).join("; ")}`,
    );
  }
  lines.push(``, profileBrief((await getProfile(scope))));

  return lines.join("\n");
}

/**
 * What the advice cache is keyed on for the holdings: the portfolio's SHAPE.
 *
 * NOT THE BRIEF ABOVE, which the first version hashed whole. The brief carries
 * market values, so every price tick changed the key and a sync that imported
 * nothing still re-billed a full Opus call — five in one evening against none
 * in the twelve days before. A 1% price move is no reason to rethink a plan; a
 * position arriving, leaving, losing its price, or drifting a whole point of
 * the portfolio is. Positions are sorted by name so the key does not depend on
 * the order holdings happen to come back in.
 */
export function portfolioShape(a: ReturnType<typeof analysePortfolio>): string {
  return a.positions
    .map((p) => `${p.isin ?? p.name}|${p.priced ? "p" : "c"}|${Math.round(p.weight)}`)
    .sort()
    .join(";");
}
