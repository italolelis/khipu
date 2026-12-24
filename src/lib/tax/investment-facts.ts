/* ---------------------------------------------------------------------------
   THE INVESTMENT FACTS A TAX PACK READS (#47), built from the reader's scope.

   ONE BATCHED READ PER KIND OF FACT, FOR THE WHOLE HISTORY. The list of Tax
   years builds every year's pack, and a ledger is a walk over every trade ever
   made, so this is built once per pack country and shared across the years
   (`TaxFacts.investments` is lazy; the Tax service holds the promise).

   EVERYTHING IS CONVERTED HERE, AT EACH ROW'S OWN DATE, into the pack's
   currency (AGENTS.md: FX at the date of the valuation, never today's). A row
   with no rate on its date arrives as null and the rule that needs it withholds:
   a figure in the wrong currency summed with the rest is the failure this
   refuses.

   THE TRADES ARE THE PORTFOLIO'S, restated for splits and stripped of a
   broker's own split pair (`loadTrades`, ADR-0018), so the two ledgers start from
   the same facts and differ only in how they match.
--------------------------------------------------------------------------- */

import type { Scope } from "@/lib/scope";
import { loadTrades } from "@/lib/performance";
import { convert, loadFxRates } from "@/lib/money/currency";
import { getAdapter } from "@/lib/sources/registry";
import { CRYPTO_ASSET_CLASS } from "@/lib/portfolio";
import { isIsin } from "@/lib/security-id";
import { readerSecurities } from "@/lib/prices/sync";
import { buildTaxLedger, type LedgerTrade } from "./ledger";
import { ownershipShare } from "./share";
import type { FormsPack, InvestmentFacts, TaxPaymentFacts, TaxRewardFacts, TaxSecurityFacts } from "./types";

/**
 * Whether a security is a coin: BY WHAT THE SOURCE SAID IT IS, its asset class.
 *
 * Not by the shape of its key. A `coin:` key is minted FROM the class at import
 * (AGENTS.md § Price providers), so reading the class back out of the key closes
 * a circle, and a coin a Source files under any other key was matched as a share
 * and put on Anlage KAP. The key is read only when NO class is recorded at all,
 * where it is the one trace of the class it was minted from: a coin bought and
 * sold between two syncs leaves trades and no holding to carry a class.
 */
export function isCoin(s: { id: string; assetClass: string | null }): boolean {
  return s.assetClass !== null ? s.assetClass === CRYPTO_ASSET_CLASS : s.id.startsWith("coin:");
}

export async function investmentFacts(
  scope: Scope, jurisdiction: { code: string; currency: string; forms: FormsPack },
): Promise<InvestmentFacts> {
  const to = jurisdiction.currency;
  const [rates, accounts, securities, holdings, classifications, income, trades] = await Promise.all([
    loadFxRates(scope),
    scope.store.accounts.list(),
    readerSecurities(scope),
    scope.store.holdings.list(),
    scope.store.tax.classifications(jurisdiction.code),
    scope.store.reports.taxIncome(),
    loadTrades(scope),
  ]);
  const money = (amount: number, currency: string, date: string) => convert(amount, currency, to, date, rates);

  const accountFacts: InvestmentFacts["accounts"] = new Map(accounts.map((a) => {
    const adapter = a.institution ? getAdapter(a.institution) : undefined;
    return [a.id, {
      id: a.id, name: a.name,
      source: adapter?.id ?? null, sourceName: adapter?.name ?? null,
      taxAtSource: adapter?.capabilities.taxAtSource ?? null,
      share: ownershipShare(a, jurisdiction.forms),
    }];
  }));

  /* THE ASSET CLASS A SOURCE SET, AND ONLY THIS READER'S SOURCES: the class their
     own imports filed (`readerSecurities`), then their holding. It is the Source
     saying whether a thing is a fund, and the only fact here that may be read as
     a classification. It was the SHARED row's class first, which any reader's
     import could set, so another reader filing an ISIN as a coin moved this
     reader's fund onto the crypto ledger and off Anlage KAP (ADR-0041). Nothing
     shared decides `coin`: `assetClass` (the shared row's) is not read here. */
  const heldClass = new Map(holdings.filter((h) => h.isin && h.assetClass).map((h) => [h.isin!.toUpperCase(), h.assetClass!]));
  const byId = new Map(classifications.map((c) => [c.securityId, c]));
  const securityFacts = new Map<string, TaxSecurityFacts>();
  const known = new Map(securities.map((s) => [s.id, s]));
  /* THE READER'S SECURITIES, NOT THE CATALOGUE'S. `shared.securities` is every
     Security any reader holds, shared so a price is fetched once; it used to be
     listed whole, so the classification task showed one reader another's funds
     and sent them to a model with theirs. A Security is the reader's when they
     traded it, were paid on it, hold it, or classified it. */
  const heldIsins = new Set(holdings.flatMap((h) => (h.isin ? [h.isin.toUpperCase()] : [])));
  const ids = new Set([
    ...securities.filter((s) => s.isin && heldIsins.has(s.isin.toUpperCase())).map((s) => s.id),
    ...classifications.map((c) => c.securityId),
    ...trades.map((t) => t.securityId),
    ...income.map((r) => r.paidOn).filter((x): x is string => x !== null),
  ]);
  for (const id of ids) {
    const s = known.get(id);
    const c = byId.get(id);
    const assetClass = s?.readerClass ?? heldClass.get(id.toUpperCase()) ?? null;
    const classification = c && (c.provenance !== "MODEL" || c.confirmed) ? { value: c.value, provenance: c.provenance } : null;
    /* A MODEL'S PROPOSAL FIRST, THEN THE SOURCE'S LABEL through the pack's map:
       both are proposals, pre-selected for the reader and counting for nothing
       until saved. A model read the fund's documents; a broker's label did not. */
    const fromClass = assetClass ? jurisdiction.forms.classificationFromAssetClass?.[assetClass] : undefined;
    const proposal: TaxSecurityFacts["proposal"] = c && c.provenance === "MODEL" && !c.confirmed
      ? { value: c.value, citation: c.citation, from: "MODEL" }
      : !classification && fromClass ? { value: fromClass, citation: null, from: "SOURCE" } : null;
    securityFacts.set(id, {
      id, name: s?.name ?? id, isin: s?.isin ?? (isIsin(id) ? id : null),
      assetClass, coin: isCoin({ id, assetClass }), classification, proposal,
    });
  }

  /* PAYMENTS AND THE TAX TAKEN FROM THEM, paired by the link the adapter wrote
     and by nothing else. A tax row whose payment is not in the same account, or
     that names none, is a stray: kept and named, never attached by a guess. */
  const payments = new Map<string, TaxPaymentFacts>();
  const strayTaxes: InvestmentFacts["strayTaxes"] = [];
  for (const r of income) {
    if (r.kind === "tax") continue;
    payments.set(`${r.accountId}|${r.externalId}`, {
      accountId: r.accountId, date: r.date, kind: r.kind, securityId: r.paidOn, description: r.description,
      amount: money(r.amount, r.currency, r.date), taxes: [],
    });
  }
  for (const r of income) {
    if (r.kind !== "tax") continue;
    const payment = r.taxOf ? payments.get(`${r.accountId}|${r.taxOf}`) : undefined;
    if (!payment) { strayTaxes.push({ accountId: r.accountId, date: r.date, description: r.description }); continue; }
    const amount = money(-r.amount, r.currency, r.date);
    payment.taxes.push({ amount, country: r.taxCountry });
  }

  /* A TRADE'S MONEY IN THE PACK'S CURRENCY, at its own date. Zero is zero in any
     currency, so a movement for nothing is not made "unconvertible" by a missing
     rate. A Reward's basis with no rate is NULL with the rate named, never dropped:
     dropped, it read as a unit that arrived in kind and was paired with another
     account's departure, inheriting a cost it never had. */
  const ledgerMoney = (t: { amount: number; basis?: number; reward?: true; currency: string; date: string }) => {
    const at = (n: number) => (n === 0 ? 0 : money(n, t.currency, t.date));
    /* A REWARD THE SOURCE GAVE NO VALUE FOR is the same hole by another route: no
       basis, and so read as an arrival in kind and paired with a departure. */
    if (t.basis === undefined && t.reward) {
      return { amount: at(t.amount), basis: null, basisGap: `the Source gave no value for it on the day it arrived` };
    }
    if (t.basis === undefined) return { amount: at(t.amount) };
    const basis = at(t.basis);
    return {
      amount: at(t.amount), basis,
      ...(basis === null ? { basisGap: `no exchange rate for ${t.currency} on ${t.date}` } : {}),
    };
  };

  const matching = jurisdiction.forms.matching.security;
  const ledger = matching
    ? buildTaxLedger(trades
      .filter((t) => !securityFacts.get(t.securityId)?.coin)
      .map((t): LedgerTrade => ({
        accountId: t.accountId, securityId: t.securityId, date: t.date, quantity: t.quantity,
        ...ledgerMoney(t),
        movement: t.movement ?? null,
      })), matching)
    : null;

  /* CLOSES, READ ONCE PER SYMBOL WHEN FIRST ASKED FOR. */
  const symbolOf = new Map(securities.map((s) => [s.id, s.symbol]));
  const histories = new Map<string, Promise<Array<{ date: string; close: number; currency: string }>>>();
  const history = (symbol: string) => {
    let h = histories.get(symbol);
    if (!h) {
      h = scope.shared.prices.histories([symbol]).then((m) => m.get(symbol) ?? []);
      histories.set(symbol, h);
    }
    return h;
  };

  /* --- #49 --- COINS HAVE THEIR OWN LEDGER under the pack's crypto matching: a coin
     is a thing the BMF letter matches per wallet, which may differ from how the
     pack matches shares, and a coin never reaches the securities ledger. */
  const cryptoMatching = jurisdiction.forms.matching.crypto;
  const cryptoLedger = cryptoMatching
    ? buildTaxLedger(trades
      .filter((t) => securityFacts.get(t.securityId)?.coin)
      .map((t): LedgerTrade => ({
        accountId: t.accountId, securityId: t.securityId, date: t.date, quantity: t.quantity,
        ...ledgerMoney(t),
        movement: t.movement ?? null,
      })), cryptoMatching)
    : null;

  /* REWARDS AS INCOME ON ARRIVAL (GLOSSARY § Reward): the value the ledger takes
     as the lot's cost is the same figure Anlage SO takes as income, from the same
     conversion, so the two cannot disagree. A unit leaving is never a Reward. */
  const rewards: TaxRewardFacts[] = trades
    .filter((t) => t.reward && t.quantity > 0 && securityFacts.get(t.securityId)?.coin)
    .map((t) => {
      const at = { accountId: t.accountId, securityId: t.securityId, date: t.date, quantity: t.quantity };
      const m = ledgerMoney(t);
      return "basis" in m && m.basis !== null && m.basis !== undefined
        ? { ...at, value: m.basis }
        : { ...at, value: null, gap: ("basisGap" in m && m.basisGap) || "no value on record" };
    });
  /* --- end #49 --- */

  return {
    accounts: accountFacts,
    securities: securityFacts,
    payments: [...payments.values()],
    strayTaxes,
    ledger,
    cryptoLedger, // #49
    rewards,
    async yearCloses(securityId, year) {
      const symbol = symbolOf.get(securityId);
      if (!symbol) return { first: null, last: null };
      const inYear = (await history(symbol)).filter((p) => p.date.startsWith(`${year}-`));
      const at = (p: { date: string; close: number; currency: string } | undefined) => {
        if (!p) return null;
        const price = money(p.close, p.currency, p.date);
        return price === null ? null : { date: p.date, price };
      };
      return { first: at(inYear[0]), last: at(inYear.at(-1)) };
    },
  };
}
