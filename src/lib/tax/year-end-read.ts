/* ---------------------------------------------------------------------------
   THE READING HALF OF THE YEAR-END FINDINGS (#50): builds `YearEndFacts` from the
   reader's scope and runs the residence pack's rules over them. The engine and
   its window are `year-end.ts`; see there for why silence is the answer for a
   country with no rules.
--------------------------------------------------------------------------- */

import type { Scope } from "@/lib/scope";
import type { Signal } from "@/lib/signals";
import { lotsFor } from "@/lib/performance";
import { getJurisdiction } from "@/lib/tax/registry";
import { residenceFor } from "@/lib/tax/residence";
import { investmentFacts } from "@/lib/tax/investment-facts";
import { taxYearOf } from "@/lib/tax/pack";
import type { InvestmentFacts, YearEndCryptoLot, YearEndFacts } from "@/lib/tax/types";
import { runYearEnd, toSignal } from "./year-end";


/**
 * The year-end findings for the reader as of `asOf`: none unless the open
 * year's residence has a pack that declares rules.
 */
export async function taxYearEndSignals(scope: Scope, asOf: string): Promise<Signal[]> {
  const year = taxYearOf(asOf);
  const residence = await residenceFor(scope, year, year);
  if (residence.country === null || residence.changedResidence) return [];
  const jurisdiction = getJurisdiction(residence.country);
  const forms = jurisdiction.forms;
  if (jurisdiction.code !== residence.country || !forms?.yearEnd?.length) return [];

  let investments: Promise<InvestmentFacts> | undefined;
  let lots: Promise<YearEndCryptoLot[]> | undefined;
  const allowance = jurisdiction.allowances[0];
  const facts: YearEndFacts = {
    asOf, year, residence: residence.country, currency: jurisdiction.currency,
    allowance: allowance?.amount ? { label: allowance.label, localName: allowance.localName, amount: allowance.amount } : null,
    cryptoHolding: jurisdiction.cryptoHoldingPeriod ?? null,
    investments: () => (investments ??= investmentFacts(scope, { code: jurisdiction.code, currency: jurisdiction.currency, forms })),
    cryptoLots: () => (lots ??= coinLots(scope)),
  };
  return (await runYearEnd(forms.yearEnd, facts)).map((f) => toSignal(f, year));
}

/**
 * Every coin lot still held, from the portfolio's ledger. THE PORTFOLIO'S
 * DISPOSAL ORDER, NOT THE PACK'S PER-WALLET ONE: which lots remain can differ
 * when one coin sits in two wallets, but each lot's acquisition date, and so the
 * date its period runs out, is a fact of the purchase either way. The finding
 * says what the lot is and when it passes, and nothing about a sale.
 */
async function coinLots(scope: Scope): Promise<YearEndCryptoLot[]> {
  const [ledgers, securities] = await Promise.all([lotsFor(scope), scope.shared.securities.list()]);
  const names = new Map(securities.map((s) => [s.id, s.name]));
  const out: YearEndCryptoLot[] = [];
  for (const [securityId, ledger] of [...ledgers].sort(([a], [b]) => a.localeCompare(b))) {
    if (!securityId.startsWith("coin:")) continue;
    const name = names.get(securityId) ?? securityId.slice("coin:".length);
    for (const l of ledger.lots) out.push({ securityId, name, acquired: l.date, quantity: l.quantity });
  }
  return out;
}
