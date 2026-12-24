import { z } from "zod";

/* ---------------------------------------------------------------------------
   The full data contract.

   Everything the dashboard can ever show is described here, even where the UI
   only ships a stub today. Adding a view later must never require a schema
   migration of your data files — that is the whole point of defining it up
   front. Every section except `meta` is optional, so a file containing only
   `periods` is valid and renders the Cashflow view alone.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   Buckets.

   THREE OF THESE ARE SPENDING AND ONE IS NOT, and keeping that distinction in
   the type system rather than in everyone's head is the point.

   `bucketTotals` does `t[line.bucket] += amount` over a fixed three-key
   object. Add a fourth bucket to the same list and every income line makes it
   `undefined + amount`, which is NaN — and NaN propagates silently through
   every derived figure on the page rather than throwing anywhere.

   So a spending LINE can only carry a spending bucket, enforced by
   `SPEND_BUCKETS`, while a CATEGORY may be any of the four. The rollup routes
   income-bucket categories into the income breakdown and never into `lines`.
--------------------------------------------------------------------------- */
export const SPEND_BUCKETS = ["fixed", "invest", "variable"] as const;
export type SpendBucket = (typeof SPEND_BUCKETS)[number];

export const BUCKETS = [...SPEND_BUCKETS, "income"] as const;
export type Bucket = (typeof BUCKETS)[number];

/** How complete a period's source data is. Drives the "partial" badge. */
export const COVERAGE = ["full", "partial"] as const;

const money = z.number().finite();
const isoDate = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/, "expected YYYY-MM or YYYY-MM-DD");

/* ------------------------------- cashflow -------------------------------- */

export const lineSchema = z.object({
  category: z.string().min(1),
  /**
   * The Category this line belongs to, where one is known.
   *
   * Budgets match on this rather than on the name, so renaming a category does
   * not silently detach its budget.
   *
   * IT USED TO MEAN "DERIVED FROM TRANSACTIONS" and no longer does. Since khipu-private#79 a
   * reconstructed line acquires an id too, by matching the typed name against
   * the tree — so the presence of an id stopped distinguishing the two kinds,
   * and anything that needs the distinction wants `reconstructed` below.
   */
  categoryId: z.string().optional(),
  /**
   * Typed by hand off a paper statement, rather than summed from transactions.
   *
   * WHICH MATTERS TO WHAT THE LINE CAN BE CALLED. A reconstructed line for a
   * Parent category is the WHOLE AREA's figure — whoever typed it had one
   * number for the month, children included. Labelling it "(direct)", the way a
   * derived parent line is labelled to separate it from its children, asserts
   * the opposite of what it is. The arithmetic is unaffected either way, so
   * nothing but a reader believing the label would ever have noticed.
   */
  reconstructed: z.boolean().optional(),
  amount: money,
  bucket: z.enum(SPEND_BUCKETS),
  /** Optional free-text provenance, surfaced in tooltips. */
  note: z.string().optional(),
});

export const periodSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  /** Short form for the filter pills, e.g. "Jun". Falls back to `label`. */
  shortLabel: z.string().optional(),
  coverage: z.enum(COVERAGE).default("full"),
  /** Shown under the filter row — say what is missing when coverage is partial. */
  coverageNote: z.string().optional(),
  /** Longer commentary rendered in the callout below the charts. */
  note: z.string().optional(),
  netIncome: money,
  /**
   * Where the income came from, when that is knowable.
   *
   * Only a month derived from transactions can answer this — a
   * hand-reconstructed aggregate has a total and nothing behind it. Absent
   * rather than faked, so the chart can show one unlabelled inflow instead of
   * inventing a payer.
   */
  income: z.array(z.object({ source: z.string(), amount: money })).optional(),
  /**
   * The income of the live sources, by the Category each credit is filed under (khipu-private#420).
   *
   * Live transactions only: a hand-reconstructed aggregate's income has no
   * Category behind it, so the difference between `netIncome` and the sum of
   * these is income that cannot be attributed, and the caller says so rather
   * than inventing a stream. A null `categoryId` is unsorted income; a
   * `bucket` other than `income` is a credit filed under a spending Category.
   */
  streams: z.array(z.object({
    categoryId: z.string().nullable(),
    category: z.string().nullable(),
    bucket: z.string().nullable(),
    amount: money,
  })).optional(),
  /** Set true for a synthesised period such as an average of other periods. */
  derived: z.boolean().default(false),
  /** The Sources a stored aggregate in this month accounts for; absent when the month is built from transactions alone (#152). */
  covers: z.array(z.string()).optional(),
  /**
   * What the month's share trades sold over and above what they bought, when it
   * is more than nothing. A net sale is neither income nor saving: it leaves the
   * investing bucket at zero and is carried into the months after it, and every
   * surface that shows a savings rate names it (`lib/net-sales.ts`).
   */
  netSales: money.optional(),
  /**
   * What moved to or from accounts Khipu does not hold this month, gross: the legs
   * whose counterparty is the owner's own name with no partner imported. They are in
   * neither income nor spending, so the month's rate cannot see them; this is how a
   * surface names them and how the rate is withheld when they are most of the
   * income (`lib/own-transfers.ts`). Absent when there were none.
   */
  ownTransfers: z.object({ in: money, out: money, currency: z.string().min(3), unconverted: z.number().int().nonnegative().optional() }).optional(),
  /**
   * No bank or card reaches this month: every spending source's history begins
   * after it, or ended before it with no connection to bring more. Whatever sits in
   * the month (a broker's dividends, say) is not a month of nothing spent but a gap
   * in the DATA, so an average leaves it out and says so. Absent when any spending
   * source reaches the month, and when the reader has none at all.
   */
  noSpendingData: z.boolean().optional(),
  /**
   * Transactions of the month's ADDITIVE Sources left out of its figures because their
   * currency had no published rate on the day, by what they would have been: income,
   * spending (fixed and variable) or investing. Absent when there were none. The
   * coverage note says the same in words; this is the count a caller sums over months
   * (Wrapped, which must withhold a rate whose income or investing is short).
   */
  unconverted: z.object({
    income: z.number().int().nonnegative(),
    spend: z.number().int().nonnegative(),
    invest: z.number().int().nonnegative(),
  }).optional(),
  lines: z.array(lineSchema).min(1),
});

export const oneOffSchema = z.object({
  label: z.string().min(1),
  amount: money,
  periodId: z.string().optional(),
  date: isoDate.optional(),
  note: z.string().optional(),
});

export const budgetSchema = z.object({
  categoryId: z.string().min(1),
  /** Denormalised for display. The id is what matches. */
  category: z.string().min(1),
  monthly: money,
});

/* ------------------------------ net worth -------------------------------- */

/* ---------------------------------------------------------------------------
   THE ACCOUNT KINDS, AND THIS IS THE ONLY PLACE THEY ARE LISTED.

   They were listed in five: this enum, the adapter port's union, the accounts
   server action, the settings table and a label map in the net worth view. No
   two agreed. `credit` was in four of them — the amex adapter mints it, the UI
   offers it, the real database holds one — and absent from this one, so
   `accountSchema` would have rejected a real account. Nobody found out because
   the read model cast past the mismatch instead of parsing it.

   THE KIND IS NOT COSMETIC. It decides whether a balance is cash, and whether
   money moving into the account is saving or spending. There are three classes
   of it and the difference is worth stating, because "not cash" is arrived at
   for two entirely different reasons:

     cash                checking, savings, cash. Summed as liquid.
     cash, held elsewhere  brokerage. Its balance is uninvested cash at a
                         broker, added to investments.
     never cash          pension, credit, custody, other. A card balance is a
                         debt, and a CUSTODY balance is already counted as the
                         holding it belongs to. A PENSION balance is provision:
                         uninvested money inside the wrapper, counted the way
                         brokerage cash is but never as spendable cash.

   THIS LINE USED TO READ "a pension is valued from its own record", which was an
   intention with nothing enforcing it — and holdings walked straight past the
   comment. `PENSION_ACCOUNT_KINDS` in lib/selectors is the mechanism, and argues
   it; this is a description rather than a hope.

   `custody` is the one added for crypto, and its whole purpose is that last
   line. Net worth sums liquid accounts as cash, adds brokerage balances as
   cash, and separately sums every holding. A coin's value lives in its holding,
   so a custody account given the brokerage kind would be counted twice — once
   as cash, once as the coin — silently. Being in neither set makes that
   structurally impossible rather than a rule somebody has to remember, which is
   why this is a new kind rather than a reuse of brokerage.
--------------------------------------------------------------------------- */

export const ACCOUNT_KINDS = [
  "checking", "savings", "brokerage", "pension", "cash", "credit", "custody", "other",
] as const;

export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/**
 * The kinds that ARE cash — the first of the three classes described above.
 *
 * HERE RATHER THAN AT ONE CALL SITE, because two now ask the same question and a
 * third would have made it three. `selectors.ts` asks it to decide what is summed
 * as liquid; `lib/balances.ts` asks it to decide which accounts can have a balance
 * worked out from their own rows at all. That is the same claim about what a kind
 * MEANS, so it is one set — a cash-like kind added to `ACCOUNT_KINDS` and
 * forgotten lands silently in "contributes nothing" in the first and "no figure at
 * all" in the second, and `parseAccountKind` cannot catch either, because such a
 * kind is perfectly valid.
 *
 * A MEANINGFUL SUBSET IS NOT A COPY OF THE VOCABULARY, which is the distinction
 * `account-kinds.test.ts` draws and the reason this may exist at all. It names
 * three of eight because three of them are cash.
 */
export const LIQUID_KINDS: ReadonlySet<AccountKind> = new Set(["checking", "savings", "cash"]);

/** How a kind is written wherever one is shown or chosen. */
export const ACCOUNT_KIND_LABEL: Record<AccountKind, string> = {
  checking: "Checking", savings: "Savings", brokerage: "Brokerage",
  pension: "Pension", cash: "Cash", credit: "Credit card",
  custody: "Custody", other: "Other",
};

/**
 * A stored kind, checked rather than asserted.
 *
 * THE READ MODEL USED TO CAST HERE, and the cast is what made the `credit`
 * mismatch survive. It also became more dangerous the moment `custody` existed:
 * an unrecognised kind falls through to "in neither the liquid set nor the
 * brokerage filter, so it contributes nothing" — which is now exactly what a
 * CORRECT custody account does. A silent understatement and a deliberate
 * exclusion became the same thing on screen.
 *
 * So it throws, and names both the account and the value. Every writer — the
 * adapters through the port, the accounts UI through `ACCOUNT_KINDS` — is typed
 * against this list, so reaching this is a hand-edited row or a migration that
 * did not run, and neither should be met with a plausible net worth.
 */
export function parseAccountKind(raw: string, accountName: string): AccountKind {
  if ((ACCOUNT_KINDS as readonly string[]).includes(raw)) return raw as AccountKind;
  throw new Error(
    `Account "${accountName}" has kind "${raw}", which is not one of ` +
    `${ACCOUNT_KINDS.join(", ")}. Net worth cannot say whether that balance is cash.`,
  );
}

/**
 * Where a balance came from. Reported by the source, or summed by Khipu.
 *
 * NAMED, because three modules need the same two words: the read model here, the
 * Accounts route's own overview, and `lib/balances.ts` which produces the second
 * of them. Two string unions keyed on the same idea is how one of them grows a
 * third value the others have never heard of.
 */
export type BalanceSource = "reported" | "derived";

export const accountSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  institution: z.string().optional(),
  kind: z.enum(ACCOUNT_KINDS),
  currency: z.string().length(3).default("EUR"),
  /** In the account's OWN currency. What the bank says, unconverted. */
  balance: money,
  /**
   * The same balance in the reporting currency, or null when no rate exists.
   *
   * A SEPARATE FIELD, and nullable, on purpose. Every total in the app used
   * `balance` directly, which meant a dollar was added to a euro figure as
   * though the rate were 1 — roughly a 12% overstatement, with nothing on
   * screen to hint at it. Converting `balance` in place would have fixed the
   * totals and quietly broken every display that shows an account its own
   * way; returning the input when no rate is known would have reintroduced the
   * same silent error under a new name.
   *
   * So: `balance` is always the bank's figure, `baseBalance` is what may be
   * summed, and null means "cannot be summed, say so".
   */
  baseBalance: z.number().nullable().default(null),
  /**
   * Whether the balance is the institution's figure or Khipu's arithmetic.
   *
   * ABSENT MEANS NOBODY HAS ONE, and `queries.ts` turns that into a `0` two lines
   * from where this is set — which is the conflation that left an account holding
   * thousands of euros reporting nothing and looking empty. `lib/balances.ts` closes
   * the honest half of it by summing the rows where that is defensible; this field
   * is what stops the result being read as the bank's own word for it.
   */
  balanceSource: z.enum(["reported", "derived"]).optional(),
  /**
   * WHY NOBODY HAS A BALANCE FOR THIS ACCOUNT, present only when nobody does.
   *
   * THE EXPLICIT HALF OF WHAT `balanceSource` LEAVES ABSENT. Absence there means
   * "no figure", but it is also what a fixture, an older caller or a read that
   * never set it looks like, so a total cannot treat it as a claim. This field is
   * the claim: `queries.ts` sets it when no snapshot was reported and none could
   * be worked out, and `netWorth()` names the account instead of summing the
   * `0` that `balance` carries for it. The text is a sentence for a reader: what
   * the bank sent in the Aggregator's feed report, else that nothing is recorded.
   */
  balanceWithheld: z.string().min(1).optional(),
  asOf: isoDate.optional(),
  /** Annual interest rate as a percentage, e.g. 1.51. Drives the idle-cash check. */
  interestRate: z.number().optional(),
  note: z.string().optional(),
});

export const holdingSchema = z.object({
  /** Row id, present when read from the database. */
  id: z.number().optional(),
  name: z.string().min(1),
  isin: z.string().optional(),
  accountId: z.string().optional(),
  value: money,
  shares: z.number().optional(),
  costBasis: z.number().optional(),
  assetClass: z.string().optional(),
  geography: z.string().optional(),
  /** Current market value, when known. `value` alone is cost basis. */
  marketValue: z.number().optional(),
  marketValueAsOf: isoDate.optional(),
  /** The ticker this instrument resolved to. Absent means it never has. */
  symbol: z.string().optional(),
  /**
   * The key this holding's Security is filed under — `coin:BTC`, an ISIN.
   *
   * Carried because the client cannot derive it: `securityKeyFor` lives beside
   * the database driver, and a second implementation in a component is how a
   * view comes to look up lots under a key nothing files them by.
   */
  securityId: z.string().optional(),
  /** Where `marketValue` came from — `provider` or `manual`. */
  marketValueSource: z.string().optional(),
});

/* Debt, as the read model carries it.

   `outstanding` IS DERIVED AND `principal` IS NOT THE ANSWER. The table this
   replaced stored only the original principal, and `netWorth` summed it — so
   somebody five years into a mortgage saw a debt that had not moved since the
   day they signed. The balance comes from lib/property, which runs the
   schedule; nothing stores it. */
export const loanSchema = z.object({
  id: z.number(),
  propertyId: z.number().nullable(),
  name: z.string().min(1),
  lender: z.string().nullable(),
  currency: z.string(),
  facility: money,
  drawn: money,
  outstanding: money,
  /** `outstanding` in the reporting currency. Null when no rate exists. */
  baseOutstanding: money.nullable(),
  /** The annual interest rate as a percentage. Optional only for fixtures; the table requires it. */
  annualRate: z.number().optional(),
});

/* A property, at what it cost.

   NO `currentValue`, NO `irr`, NO `monthlyCashflow`. All three were stored
   before and all three are derived — and a market value is not merely derived
   but unknowable until a sale, so it is never asserted here. `atCost` is a
   fact: price plus what it cost to buy. */
export const propertySchema = z.object({
  id: z.number(),
  name: z.string().min(1),
  countryCode: z.string().nullable(),
  use: z.string(),
  status: z.string(),
  currency: z.string(),
  atCost: money,
  /** What it contributes to net worth: `atCost`, or a marked admissible valuation. */
  value: money,
  /** cost | valuation. Shown wherever `value` is, because they are different claims. */
  valueBasis: z.string(),
  debt: money,
  paymentScheduleUnknown: z.boolean().default(false),
  /** `value` in the reporting currency. Null when no rate exists. */
  baseValue: money.nullable(),
});

export const pensionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.string().optional(),
  currentValue: money,
  monthlyContribution: money.optional(),
  projectedValue: money.optional(),
  retirementDate: isoDate.optional(),
  /** The day the provider gave `currentValue` for. Absent on rows that never had one. */
  valueDate: isoDate.optional(),
  note: z.string().optional(),
});

export const goalSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  target: money,
  targetDate: isoDate.optional(),
  note: z.string().optional(),
  /**
   * The accounts whose balance IS this Goal's progress.
   *
   * NO `current` FIELD, AND ITS ABSENCE IS THE DESIGN. Progress is derived from
   * these on read; a figure carried here would be a second answer, free to
   * disagree with the money it describes.
   */
  fundedBy: z.array(z.string().min(1)).default([]),
});

/** A point-in-time net worth observation, for the trend chart. */
export const netWorthPointSchema = z.object({
  date: isoDate,
  assets: money,
  liabilities: money,
});

/* -------------------------------- root ----------------------------------- */

export const financeSchema = z.object({
  meta: z.object({
    owner: z.string().optional(),
    currency: z.string().length(3).default("EUR"),
    updatedAt: isoDate.optional(),
    /** Marginal tax rate as a percentage — used for after-tax framing. */
    marginalRate: z.number().optional(),
    /**
     * The user's thresholds, carried alongside the figures.
     *
     * Here rather than passed as a prop because every view that renders a
     * number also needs to know what counts as too much of it, and threading
     * that through each layer separately invites one view judging by a
     * different rule than the next.
     */
    preferences: z.record(z.string(), z.unknown()).optional(),
  }),
  periods: z.array(periodSchema).default([]),
  oneOffs: z.array(oneOffSchema).default([]),
  budgets: z.array(budgetSchema).default([]),
  accounts: z.array(accountSchema).default([]),
  holdings: z.array(holdingSchema).default([]),
  loans: z.array(loanSchema).default([]),
  properties: z.array(propertySchema).default([]),
  pensions: z.array(pensionSchema).default([]),
  goals: z.array(goalSchema).default([]),
  netWorthHistory: z.array(netWorthPointSchema).default([]),
});

export type Line = z.infer<typeof lineSchema>;
export type Period = z.infer<typeof periodSchema>;
export type OneOff = z.infer<typeof oneOffSchema>;
export type Budget = z.infer<typeof budgetSchema>;
export type Account = z.infer<typeof accountSchema>;
export type Holding = z.infer<typeof holdingSchema>;
export type Loan = z.infer<typeof loanSchema>;
export type PropertySummary = z.infer<typeof propertySchema>;
export type Pension = z.infer<typeof pensionSchema>;
export type Goal = z.infer<typeof goalSchema>;
export type FinanceData = z.infer<typeof financeSchema>;

export type ParseResult =
  | { ok: true; data: FinanceData }
  | { ok: false; errors: string[] };

/** Parse untrusted JSON into a FinanceData, returning readable errors. */
export function parseFinance(raw: unknown): ParseResult {
  const r = financeSchema.safeParse(raw);
  if (r.success) return { ok: true, data: r.data };
  return {
    ok: false,
    errors: r.error.issues
      .slice(0, 12)
      .map((i) => `${i.path.join(".") || "(root)"} — ${i.message}`),
  };
}
