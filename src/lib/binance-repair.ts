import { FIAT, STABLE } from "@/lib/sources/binance/map";
import type { Transaction } from "@/domain/transactions";
import { isReward } from "@/lib/rewards";
import { normaliseSecurityId } from "@/lib/security-id";
import { CRYPTO_ASSET_CLASS, CRYPTO_PROVIDER } from "@/lib/prices/routing";
import { readerSecurities, securityKeyFor, symbolsFor } from "@/lib/prices/sync";
import { transact, type Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   REPAIRING ROWS IMPORTED BEFORE A BINANCE FILL WAS A TRADE.

   Two defects were fixed at their source and left their results in stored rows:

     1. A fill, its stablecoin leg and a card purchase were imported with no
        `movement`, so every income and spending query read a sale as income and a
        buy as saving. The mapper now says `trade`; a re-sync refreshes it, but only
        for the rows the sync window fetches again, so older rows stay as they were.
     2. A coin known only from its trades was filed under the trade's counterparty
        ("Binance") with no class, so the price sync matched that NAME to an
        unrelated listing. The key is now named and classed correctly, but a
        stored security keeps its provider and symbol, and `routing.ts` lets a stored
        provider outrank the class.

   A FIAT-FOR-STABLECOIN FILL IS RE-HOMED, NOT LEFT. The old mapper booked 500 BRL bought with
   100 USDT as two rows in the reporting-currency account: the fiat as a coin (`coin:BRL`) under
   the trade's id, and the stablecoin leg under `<id>-stable`. The mapper now books ONE row, the
   stablecoin, in the fiat's own account under the trade's id. Import dedups on
   (account, external id), so a re-sync leaves both and the lot ledger counts the stablecoin
   twice. The repair leaves ONE row on the ledger, under the identity a sync books (so the next
   sync upserts in place): the stablecoin leg moved there, since its id orders it among same-day
   rows. Nothing is estimated: the fiat amount is the old BRL leg's own quantity, which the
   exchange recorded, and the stablecoin quantity and description are the old second leg's. The
   exchange's price per unit is not stored, since it could only be re-derived from figures that
   include the fee; every reader of a trade falls back to the amount when it is absent
   (`positions.ts`). A fiat-as-coin row with no such stablecoin leg to pair it with is counted and
   left; the owner decides.

   THE READER'S WORK IS NEVER DELETED, AND NOTHING IS PUT UNDER IT. Splits, a work expense, a
   property cost or instalment, a loan event, a payout and a subscription charge are about a row's
   amount and currency, and the rollup reads a split row AS its splits: moved to the new money, it would count
   the old figures in the new currency. A row carrying such records, and not the one that stays, is
   RETIRED: same date, amount and currency, all it carries still on it, but no coin and marked
   internal, so no income, spending, investment or lot figure counts it. So is a fiat leg carrying
   anything at all. See `liveRow` for which row stays.

   IT DOES NOT PRICE ANYTHING: the cleared coins resolve at the crypto provider on the next price
   sync, which needs the network. Until then the holding it cleared is carried at cost.

   WHY NOTHING DERIVED IS REBUILT HERE. Netting and the rules skip a row that has a
   security whatever its `movement` (`transfers.ts`, `rules.ts`), so no internal flag
   or category moves; income and spending are read from the rows each time, not
   stored; and the health-score history is a record of what the score WAS (ADR-0008).

   A SECOND RUN CHANGES NOTHING ONLY IF NOTHING ELSE CHANGED THE DATA IN BETWEEN: it selects what is
   wrong now, so what a sync, an import, an edit or another user's run left wrong is written again.
   Counts only, never amounts, because a script prints them.
--------------------------------------------------------------------------- */

export type BinanceRepair = {
  /** Fill rows with no movement, which now read as trades. */
  fills: number;
  /** Coin securities renamed after their coin, or filed as the class they are. */
  securitiesNamed: number;
  /** Coin securities resolved by a provider that is not the crypto one, now cleared. */
  securitiesRerouted: number;
  /** Coins on another provider with a listing the reader typed. Counted, never changed. */
  securitiesHandSet: number;
  /** Holdings whose provider-sourced market value came from a symbol being cleared, now unvalued. */
  holdingsUnvalued: number;
  /** Fiat-for-stablecoin fills stored as an old two-row pair, re-homed to the one row a sync books. */
  fillsRehomed: number;
  /** Old rows carrying the reader's own work: kept with it, internal and holding no coin. */
  retired: Array<{ id: number; date: string }>;
  /** Days on which a re-homed purchase is now ordered after a sale it was ordered before. */
  sameDaySales: string[];
  /** Rows on a fiat currency booked as a coin with no stablecoin leg to re-home them by. Counted, never changed. */
  fiatAsCoin: number;
  applied: boolean;
};

export async function repairBinanceImportOf(scope: Scope, apply: boolean): Promise<BinanceRepair> {
  const binance = new Set(
    (await scope.store.accounts.list()).filter((a) => a.institution === "binance").map((a) => a.id),
  );
  const rows = (await scope.store.transactions.list())
    .filter((t) => binance.has(t.accountId) && t.securityId && t.quantity !== null);

  const byKey = new Map(rows.map((t) => [`${t.accountId}|${t.externalId}`, t]));
  const accounts = await scope.store.accounts.list();
  /* THE OLD PAIRS, each with the row a sync books if one already did: a copy beside the pair, or,
     when the fiat is the reporting currency, the fiat leg itself with the sync's words on it. */
  const found = legacyPairs(rows).map((p) => {
    const home = accounts.find((a) => a.sourceKey === sourceKeyOf(p.currency));
    const at = home && byKey.get(`${home.id}|${p.fiat.externalId}`);
    const booked = at && at !== p.stable && (at !== p.fiat || p.fiat.description === p.stable.description)
      ? at : undefined;
    return { ...p, booked };
  });
  const work = await readerWork(scope, found.flatMap((p) => [p.fiat, p.stable, ...(p.booked ? [p.booked] : [])]));
  const pairs = found.map((p) => {
    const live = liveRow(p, work);
    const others = [...new Set([p.fiat, p.stable, p.booked ?? p.fiat])].filter((t) => t !== live);
    return {
      ...p, live,
      retire: others.filter((t) => work.filed.has(t.id)), remove: others.filter((t) => !work.filed.has(t.id)),
    };
  });
  const paired = new Set(pairs.flatMap((p) => [p.fiat.id, p.stable.id]));
  /* A ROW NEWER THAN THE LEG SORTS AFTER SALES THE LEG SORTED BEFORE. Only a purchase can suffer. */
  const sameDaySales = pairs.filter(({ fiat, stable, live }) => live !== stable && live !== fiat && stable.quantity! > 0
    && rows.some((r) => r.securityId === stable.securityId && r.date === stable.date && r.quantity! < 0
      && r.id > stable.id && (!live || r.id < live.id))).map((p) => p.stable.date);

  /* A REWARD HAS NO MONEY AND NO TRADE; every other Binance row with a quantity is a fill. A row about
     to be re-homed is not marked: it is replaced. */
  const fills = rows.filter((t) => t.movement === null && !isReward(t.description) && !paired.has(t.id));
  const fiatAsCoin = rows.filter((t) => !paired.has(t.id) && FIAT.has(t.securityId!.replace(/^coin:/, "")) && t.securityId!.startsWith("coin:"));

  /* THE SECURITIES THIS READER OWNS, because `securities` is shared and a repair run for
     one user must not rewrite a row only another user trades. */
  const holdings = await scope.store.holdings.list();
  /* THE LAST HOLDING'S NAME, as `readerSecurities` shows it, or a sync and a repair rename each other. */
  const heldName = new Map(holdings.map((h) => [securityKeyFor(h), h.name] as const));
  const mine = new Set((await scope.store.reports.tradedSecurities()).map((r) => normaliseSecurityId(r.id)));
  for (const id of heldName.keys()) mine.add(id);
  /* AS THIS READER SEES THEM (ADR-0041): the shared row keeps its first name, and the reader's own
     name and class live in their label, which is what the repair writes. */
  const coins = (await readerSecurities(scope)).filter((s) => s.id.startsWith("coin:") && mine.has(s.id));

  /* THE NAME `syncSecurities` WOULD GIVE IT NOW: the holding's own, else the coin's ticker. */
  const wantedName = (id: string) => heldName.get(id) ?? id.slice(5);
  /* A SHARED ROW WITH NO CLASS takes the coin's: the one write to it an import may still make. */
  const toName = coins.filter((s) => s.name !== wantedName(s.id) || s.assetClass == null
    || (s.readerClass ?? s.assetClass) !== CRYPTO_ASSET_CLASS);
  /* A LISTING THE READER TYPED IS THEIRS. It was checked at the provider stored here, so clearing that
     would send their ticker to an exchange that may not know it. */
  const typed = await symbolsFor(scope);
  const offExchange = coins.filter((s) => s.provider && s.provider !== CRYPTO_PROVIDER);
  const toReroute = offExchange.filter((s) => !typed.has(s.id));

  /* THE HOLDINGS A CLEARED SYMBOL PRICED. A cleared symbol leaves the stored valuation it produced in
     place, and until a sync finds a quote net worth would keep a figure from the wrong listing. A coin
     with NO listing counts too: only this repair clears one, so a provider value left on it was written
     after the clear (a price sync that had read the old symbol) or belongs to another user of the shared
     row, and the next run is what removes it. Only a PROVIDER value goes: a figure the reader typed is
     theirs. */
  const unlisted = new Set([...toReroute, ...coins.filter((s) => !s.symbol && !typed.has(s.id))].map((s) => s.id));
  const toUnvalue = holdings.filter((h) => unlisted.has(securityKeyFor(h)) && h.marketValueSource === "provider");

  const retired = pairs.flatMap((p) => p.retire.map((t) => ({ id: t.id, date: t.date })));

  if (apply) {
    /* ONE UNIT, AND THE SHARED WRITES ARE IN IT. Called by the Operation wrapper `scope` is already a
       transaction's and this nests as a savepoint; the securities go through `sharedTables()` because
       `scope.shared` is a second connection on Postgres, which would commit them before the audit row
       and keep them when it fails. */
    await transact(scope, async (tx) => {
      const shared = tx.store.sharedTables();
      for (const t of fills) {
        /* THE IMPORTER'S OWN UPSERT, which refreshes `movement` and the other facts a statement
           owns and leaves the category and the security columns alone. Every other field is
           passed back unchanged; `internalReason` is passed with `isInternal` so the
           conflict clause keeps a hand-set flag. */
        await tx.store.transactions.upsert({
          accountId: t.accountId, externalId: t.externalId, date: t.date, amount: t.amount,
          currency: t.currency, description: t.description, counterparty: t.counterparty,
          isInternal: t.isInternal, internalReason: t.internalReason, movement: "trade",
        });
      }
      for (const { fiat, stable, currency, live, retire, remove } of pairs) {
        const key = sourceKeyOf(currency);
        const home = accounts.find((a) => a.sourceKey === key) ?? await tx.store.accounts.upsertBySourceKey(key, {
          name: `Binance ${currency}`, institution: "binance", kind: "brokerage", currency, externalId: `binance-${currency}`,
        });
        if (!accounts.some((a) => a.id === home.id)) accounts.push(home);
        /* THE OTHERS GO FIRST, since (account, external id) is unique and the fiat leg can itself
           hold the key the live row takes, when the fiat is the reporting currency. */
        for (const t of remove) await tx.store.transactions.remove(t.id);
        for (const t of retire) {
          await tx.store.transactions.rehome(t.id, {
            accountId: t.accountId,
            externalId: t.accountId === home.id && t.externalId === fiat.externalId ? `${t.externalId}-fiat` : t.externalId,
            amount: t.amount, currency: t.currency, description: t.description, pricePerShare: null, movement: "trade",
            securityId: null, quantity: null, isInternal: true,
            internalReason: t.internalReason === "manual" ? "manual" : "adapter",
          });
        }
        /* The figures are the exchange's: the fiat leg's quantity is the amount received or paid. */
        const trade = {
          accountId: home.id, externalId: fiat.externalId, amount: fiat.quantity!, currency,
          description: stable.description, securityId: stable.securityId, quantity: stable.quantity,
          pricePerShare: null, movement: "trade" as const,
        };
        if (!live) {
          await tx.store.transactions.create({ ...trade, date: stable.date, counterparty: stable.counterparty });
        } else if (live === stable || live === fiat) {
          await tx.store.transactions.rehome(live.id, trade);
        }
        /* Else the sync's own row, which is already right. */
      }
      for (const s of toName) {
        /* The shared row takes the class only while it has none; the label is this reader's. */
        await shared.securities.upsert({
          id: s.id, isin: s.isin, name: wantedName(s.id), assetClass: CRYPTO_ASSET_CLASS,
        });
        await tx.store.securityLabels.record({ securityId: s.id, name: wantedName(s.id), assetClass: CRYPTO_ASSET_CLASS });
      }
      for (const s of toReroute) await shared.securities.unresolve(s.id);
      for (const h of toUnvalue) await tx.store.holdings.clearProviderValue(h.id);
    });
  }
  return {
    fills: fills.length, securitiesNamed: toName.length, securitiesRerouted: toReroute.length,
    securitiesHandSet: offExchange.length - toReroute.length,
    holdingsUnvalued: toUnvalue.length, fillsRehomed: pairs.length, retired, sameDaySales,
    fiatAsCoin: fiatAsCoin.length, applied: apply,
  };
}

type Work = { filed: Set<number>; records: Set<number> };

/**
 * Which of these rows carry something the reader put there. `records` are the ones whose money
 * something else is written against: a split, a linked record or a subscription. `filed` adds the
 * reader's own filing (the columns), which says nothing about an amount.
 *
 * WHAT A RULE SET DOES NOT COUNT (a category with its `ruleId`, an internal flag with the reason
 * `rule`): the Rule runs again. A `screened` work expense is the proposal job's own marker.
 */
async function readerWork(scope: Scope, rows: Transaction[]): Promise<Work> {
  const filed = new Set<number>();
  const records = new Set<number>();
  if (!rows.length) return { filed, records };
  const linked = new Set([
    ...await scope.store.properties.costs(),
    ...await scope.store.properties.instalments(),
    ...await scope.store.loans.events(),
    ...await scope.store.liquidations.list(),
  ].map((x) => x.transactionId));
  for (const t of rows) {
    const claim = await scope.store.workExpenses.find(t.id);
    /* A SUBSCRIPTION CHARGE IS THE ROW'S AMOUNT, CURRENCY AND ACCOUNT, whoever linked it. */
    if (linked.has(t.id) || t.subscriptionId !== null || t.subscriptionLocked
      || (claim && claim.state !== "screened") || (await scope.store.splits.list(t.id)).length) {
      records.add(t.id);
    }
    if (records.has(t.id) || t.manualCategory || t.note || t.internalReason === "manual"
      || (t.categoryId !== null && t.ruleId === null)) filed.add(t.id);
  }
  return { filed, records };
}

/**
 * The one row of an old pair that stays on the ledger, or nothing when a new one has to be written.
 *
 * THE SYNC'S ROW WHEN THE READER HAS WORKED ON IT, since nothing about it changes. Else the
 * stablecoin leg, whose id keeps its place among same-day rows, unless records are written against
 * its money. Else the fiat leg, written next to it, if it carries nothing. Else the sync's row. A
 * new row only when both old legs carry work and no sync has booked one yet, which is what the
 * next sync would have written.
 */
function liveRow({ fiat, stable, booked }: LegacyPair & { booked?: Transaction }, work: Work): Transaction | undefined {
  if (booked && work.filed.has(booked.id)) return booked;
  if (!work.records.has(stable.id)) return stable;
  return work.filed.has(fiat.id) ? booked : fiat;
}

/* THE KEY THE IMPORTER FILES A BINANCE ACCOUNT UNDER: the source id, then the mapper's own account id
   (`binance-<currency>`). Written out here because the importer builds it inline. */
const sourceKeyOf = (currency: string) => `binance-binance-${currency}`;

type LegacyPair = { fiat: Transaction; stable: Transaction; currency: string };

/** The old two-row form of a fiat-for-stablecoin fill. Pairs only what is unmistakably one: the same
 *  account, `<id>` and `<id>-stable`, the descriptions naming each other, and opposite directions. */
function legacyPairs(rows: Transaction[]): LegacyPair[] {
  const byKey = new Map(rows.map((t) => [`${t.accountId}|${t.externalId}`, t]));
  const out: LegacyPair[] = [];
  for (const fiat of rows) {
    const currency = fiat.securityId!.startsWith("coin:") ? fiat.securityId!.slice(5) : "";
    const stable = byKey.get(`${fiat.accountId}|${fiat.externalId}-stable`);
    if (!FIAT.has(currency) || !stable?.securityId?.startsWith("coin:") || !STABLE.has(stable.securityId.slice(5))) continue;
    const coin = stable.securityId.slice(5);
    const other = /^(BUY|SELL) /.exec(stable.description)?.[1];
    if (stable.description !== `${other} ${coin} via ${currency}`) continue;
    /* THE FIAT LEG NAMES ITSELF, OR CARRIES THE STABLECOIN LEG'S WORDS: when the fiat is the reporting
       currency, a re-sync books its one row over this key and the importer replaces the description. */
    const own = `${other === "BUY" ? "SELL" : "BUY"} ${currency} via ${coin}`;
    if (fiat.description !== own && fiat.description !== stable.description) continue;
    if (Math.sign(fiat.quantity!) !== -Math.sign(stable.quantity!) || fiat.quantity === 0) continue;
    out.push({ fiat, stable, currency });
  }
  return out;
}
