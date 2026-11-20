import { money } from "@/lib/format";
import { analysePortfolio, CONCENTRATION_WARN, inferAssetClass } from "@/lib/portfolio";
import type { FinanceData } from "@/lib/schema";
import { netWorth, portfolioHoldings } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   WHERE IDLE CASH GOES: A COMPUTED PLAN (khipu-private#301, ADR-0013).

   PURE, AND THE MODEL IS NOT HERE. The idle-cash candidate says HOW MUCH is spare;
   this says where it could go and in what proportions, in code, from what the
   reader already holds. The model later may attach example funds from a list
   (`example-funds.ts`); it never sizes, never picks the account and never
   introduces an instrument.

   DESTINATION: a brokerage account the reader already has. With several, the one
   already holding the most funds of the kinds in the plan, because adding to what
   is there is the least to set up and the least to learn. With none, the plan says
   "a brokerage account" and names nothing: Khipu does not choose a provider.

   THE SPLIT IS A NAMED TABLE (`SPLIT_BY_RISK`), by the risk tolerance the reader
   set. The shares-to-bonds proportions follow the equity weights of Vanguard's
   LifeStrategy range of funds (40%, 60%, 80% in shares, the rest in bonds), a
   published and checkable family of allocations for the three common appetites.
   THE CASH SLICE IS KHIPU'S OWN: those funds hold none, and a small slice kept
   as cash is a convenience choice, so it is stated as ours and not borrowed from
   them. The amounts are rounded to the cent and the largest slice absorbs the
   remainder, so the parts always add up to the whole.

   EXISTING HOLDINGS ARE READ AT MARKET VALUE, NEVER COST (`value` is cost basis;
   `marketValue` is what it is worth). A holding with no price is counted and
   said so, not shown at cost under a market-value label. Only FUNDS are offered
   as something to add to: a single company, a coin or a property is never.

   CONCENTRATION IS READ, NOT RECOMPUTED, from `netWorth` (property share) and
   `analysePortfolio` (largest position) and stated only above a named threshold.
   Silence is a valid output: below the threshold, or with unpriced positions
   that make the share unreliable, nothing is said.
--------------------------------------------------------------------------- */

export type PlanClass = "shares" | "bonds" | "cash";

/** Percent of the idle amount per class, by risk tolerance. Each row sums to 100. */
export const SPLIT_BY_RISK: Record<string, Record<PlanClass, number>> = {
  conservative: { shares: 40, bonds: 50, cash: 10 },
  moderate: { shares: 60, bonds: 30, cash: 10 },
  aggressive: { shares: 80, bonds: 15, cash: 5 },
};

/** The Profile's own words for each risk level (Settings, "Risk tolerance"). */
export const RISK_LABEL: Record<string, string> = {
  conservative: "Conservative", moderate: "Moderate", aggressive: "Aggressive",
};

/**
 * The one-line provenance a screen shows beside the split. PLAIN ON PURPOSE: it used
 * to name a fund family, which is a brand on a screen that must name no product.
 */
export const SPLIT_NOTE =
  "The mix of shares and bonds is similar to common ready-made fund splits. " +
  "The cash slice is Khipu's own. It is a starting point, not advice.";

/**
 * Property above this share of everything owned is worth saying beside a plan to
 * invest more. KHIPU'S OWN DEFAULT, not a published rule: past half, one illiquid
 * asset decides most of a net worth, which is the situation a spread of funds
 * changes. Stated beside the figure so the reader can disagree.
 */
export const PROPERTY_SHARE_NOTE_ABOVE = 50;

/**
 * The largest single holding is worth saying above this share of the portfolio.
 * It is the portfolio's own `CONCENTRATION_WARN` (25), re-exported by name so the
 * two cannot drift into saying different things on one screen.
 */
export const TOP_HOLDING_NOTE_ABOVE = CONCENTRATION_WARN;

/** The most existing holdings listed per class; the rest are a count. */
export const MAX_HOLDINGS_PER_CLASS = 3;

export type IdleHolding = {
  name: string;
  accountId?: string;
  accountName?: string;
  assetClass?: string;
  isin?: string;
  /** Market value in the reporting currency; absent when unpriced. */
  marketValue?: number;
};

export type IdleInvest = {
  /** Brokerage accounts the reader holds. */
  accounts: ReadonlyArray<{ id: string; name: string }>;
  holdings: ReadonlyArray<IdleHolding>;
  /** Percent of everything owned that is property, when known. */
  propertyShare?: number;
  /** The largest position's weight in percent, only when every position is priced. */
  top?: { name: string; weight: number };
};

export type IdlePlan = {
  risk: string;
  /** The account's name, or null when the reader has no brokerage account. */
  destination: string | null;
  split: Array<{ cls: PlanClass; percent: number; amount: number }>;
  /** Funds already held, by class, at market value, largest first. */
  holdings: Array<{ cls: "shares" | "bonds"; name: string; marketValue: number; at?: string; atDestination: boolean }>;
  /** Fund positions with no price yet, which are not listed above. */
  unpriced: number;
  /** Plain sentences, each stated only above its named threshold. */
  concentration: string[];
  /** The whole plan as a reader should be told it. */
  summary: string;
  /** The classes with a nonzero share. */
  classes: PlanClass[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const CLASS_LABEL: Record<PlanClass, string> = { shares: "shares", bonds: "bonds", cash: "cash" };

/** Which plan class a held fund serves, or null: a stock, coin or property never does. */
function planClassOf(h: IdleHolding): "shares" | "bonds" | null {
  const c = inferAssetClass({ name: h.name, isin: h.isin, assetClass: h.assetClass });
  if (c === "Equity ETF") return "shares";
  if (c === "Bonds") return "bonds";
  return null;
}

/** Split `amount` by percent, in whole cents, the largest slice taking the remainder. */
export function splitAmount(amount: number, percents: Record<PlanClass, number>): Array<{ cls: PlanClass; percent: number; amount: number }> {
  const cents = Math.round(amount * 100);
  const order = (Object.keys(percents) as PlanClass[]).filter((k) => percents[k] > 0);
  const parts = order.map((cls) => ({ cls, percent: percents[cls], cents: Math.floor((cents * percents[cls]) / 100) }));
  const rest = cents - parts.reduce((s, p) => s + p.cents, 0);
  const largest = parts.reduce((a, b) => (b.percent > a.percent ? b : a));
  largest.cents += rest;
  return parts.map((p) => ({ cls: p.cls, percent: p.percent, amount: p.cents / 100 }));
}

/** The plan for `amount` of idle cash, or null when the risk setting is not one it knows. */
export function idlePlan(input: {
  amount: number; currency: string; riskTolerance: string; invest: IdleInvest;
}): IdlePlan | null {
  const percents = SPLIT_BY_RISK[input.riskTolerance];
  if (!percents || !(input.amount > 0)) return null;
  const { invest } = input;
  const $ = (n: number) => money(round2(n), input.currency, { decimals: !Number.isInteger(round2(n)) });

  const funds = invest.holdings.flatMap((h) => {
    const cls = planClassOf(h);
    return cls ? [{ h, cls }] : [];
  });

  /* THE ACCOUNT ALREADY HOLDING THE MOST MATCHING FUNDS; ties by market value, then
     by name, so the same data always names the same account. */
  const score = (id: string) => {
    const mine = funds.filter((f) => f.h.accountId === id);
    return { n: mine.length, v: mine.reduce((s, f) => s + (f.h.marketValue ?? 0), 0) };
  };
  const dest = [...invest.accounts].sort((a, b) => {
    const sa = score(a.id), sb = score(b.id);
    return sb.n - sa.n || sb.v - sa.v || a.name.localeCompare(b.name);
  })[0] ?? null;

  const split = splitAmount(input.amount, percents);
  const inPlan = new Set(split.map((s) => s.cls));

  const priced = funds.filter((f) => (f.h.marketValue ?? 0) > 0 && inPlan.has(f.cls));
  const unpriced = funds.filter((f) => !((f.h.marketValue ?? 0) > 0) && inPlan.has(f.cls)).length;
  const holdings = (["shares", "bonds"] as const).flatMap((cls) =>
    priced.filter((f) => f.cls === cls)
      .sort((a, b) => b.h.marketValue! - a.h.marketValue! || a.h.name.localeCompare(b.h.name))
      .slice(0, MAX_HOLDINGS_PER_CLASS)
      .map((f) => ({
        cls, name: f.h.name, marketValue: f.h.marketValue!,
        ...(f.h.accountName ? { at: f.h.accountName } : {}),
        atDestination: dest !== null && f.h.accountId === dest.id,
      })));

  const concentration: string[] = [];
  if (invest.propertyShare !== undefined && invest.propertyShare > PROPERTY_SHARE_NOTE_ABOVE) {
    concentration.push(
      `Property is about ${Math.round(invest.propertyShare)}% of everything you own, so spreading some money across funds would balance that.`);
  }
  if (invest.top && invest.top.weight > TOP_HOLDING_NOTE_ABOVE) {
    concentration.push(
      `Your largest holding, ${invest.top.name}, is about ${Math.round(invest.top.weight)}% of your investments.`);
  }

  const where = dest ? `your ${dest.name} account` : "a brokerage account";
  const parts = split.map((s) => `${$(s.amount)} ${s.cls === "cash" ? "kept as cash" : `in ${CLASS_LABEL[s.cls]}`}`);
  const here = holdings.find((x) => x.atDestination && x.cls === "shares") ?? holdings.find((x) => x.atDestination);
  const summary =
    `Move ${$(input.amount)} into ${where} and split it like this: ${parts.join(", ")}.` +
    (here ? ` You already hold ${here.name} there; adding to it keeps things simple.` : "");

  return {
    risk: input.riskTolerance, destination: dest?.name ?? null, split, holdings, unpriced, concentration, summary,
    classes: split.map((s) => s.cls),
  };
}

/**
 * What the plan reads from the read model: the reader's brokerage accounts, the
 * holdings outside a pension, and the two concentration figures, taken from the
 * analyses that already compute them.
 */
export function investFrom(d: FinanceData): IdleInvest {
  const names = new Map(d.accounts.map((a) => [a.id, a.name]));
  /* THE PORTFOLIO PAGE'S OWN BASE: `portfolioHoldings` is what Portfolio, the signals and
     the health score weigh `CONCENTRATION_WARN` against, so one threshold gives one
     percentage on every surface. Filtering pension kinds here by hand would drift from it. */
  const held = portfolioHoldings(d);
  const nw = netWorth(d);
  const pf = analysePortfolio(held, names);
  const top = pf.positions[0];
  const topWeight = pf.concentration.top1; // the figure the Portfolio page compares to the threshold
  return {
    accounts: d.accounts.filter((a) => a.kind === "brokerage").map((a) => ({ id: a.id, name: a.name })),
    holdings: held.map((h) => ({
      name: h.name, accountId: h.accountId, accountName: h.accountId ? names.get(h.accountId) : undefined,
      assetClass: h.assetClass, isin: h.isin, marketValue: h.marketValue,
    })),
    ...(nw.assets > 0 ? { propertyShare: (nw.property / nw.assets) * 100 } : {}),
    /* ONLY WHEN EVERY POSITION IS PRICED: a weight over part-priced positions mixes
       cost and market value, which is a share that cannot be defended. */
    ...(top && pf.pricedCoverage >= 100 ? { top: { name: top.name, weight: topWeight } } : {}),
  };
}
