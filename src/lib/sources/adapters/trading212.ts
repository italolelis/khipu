import { pairSplitLegs, splitRatioLabel } from "@/lib/splits";
import type {
  Credentials, FetchResult, RawHolding, RawTransaction, SourceAdapter, TestResult,
} from "../types";
import { bounded, SourceUnreachable } from "../timeout";

/* ---------------------------------------------------------------------------
   Trading 212 — official Public API (beta).

   This is the only source here that returns real MARKET VALUE rather than a
   cost basis reconstructed from trade history, which is what makes performance
   analysis possible at all.

   THE ENDPOINT CHOICE MATTERS, and the reason is not obvious.

   Two endpoints return open positions and they are NOT interchangeable:

     /equity/portfolio  → ticker, quantity, currentPrice, ppl
     /equity/positions  → instrument{ticker,name,isin,currency}, quantity,
                          currentPrice, averagePricePaid,
                          walletImpact{currency,totalCost,currentValue,
                                       unrealizedProfitLoss,fxImpact}

   `/equity/positions` wins on three counts:

     1. CURRENCY. `/equity/portfolio` gives `currentPrice` in the instrument's
        OWN currency with no rate attached, so `quantity * currentPrice` silently
        mixes currencies into one meaningless sum — measured at roughly 14% off
        for a USD holding in a EUR account, with nothing on screen to show it.
        `walletImpact` is already in the account's currency.
     2. IDENTITY. Real names and ISINs ("Microsoft", US5949181045) instead of
        T212's internal tickers (MSFT_US_EQ), so positions match the same
        instrument held at another broker and the overlap analysis works.
     3. COST. `totalCost` is the account-currency cost base, so gain is exact
        rather than inferred.

   An earlier version probed both paths and used whichever answered first. That
   is wrong in a way worth recording: they have different SHAPES, so falling
   back silently produced holdings with no name and blew up in the database.
   Only one endpoint is called now.

   AUTH is genuinely ambiguous — one reference documents `Authorization: <key>`,
   another Basic over `key:secret`. Basic is what works against the live service
   today, but both are tried and the winner is reported, so a future change
   diagnoses itself instead of failing opaquely.

   RATE LIMITS are tight (positions 1 req/5s, dividends 6 req/min) and a
   connect immediately triggers a sync, so the same endpoint is hit twice within
   a second. 429 is therefore treated as "wait", not as an error.
--------------------------------------------------------------------------- */

const LIVE = "https://live.trading212.com/api/v0";
const DEMO = "https://demo.trading212.com/api/v0";

/**
 * Dividend pages to pull at most. 50 per page, ~10s apart under the rate limit,
 * so this is a 7-minute ceiling that only a full backfill ever approaches — a
 * routine sync stops at the first page older than its window.
 */
const MAX_DIVIDEND_PAGES = 40;

/**
 * Order pages to pull at most.
 *
 * Higher than the dividend ceiling because this account runs AUTOINVEST pies:
 * every monthly contribution becomes one small fill per instrument, so fills
 * outnumber dividends several times over. The endpoint is not on the tight
 * 6/min bucket, but it is paced anyway.
 */
const MAX_ORDER_PAGES = 120;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type AuthStyle = "basic" | "raw";

function authHeader(creds: Credentials, style: AuthStyle): string {
  const key = creds.apiKey ?? "";
  if (style === "raw") return key;
  return `Basic ${Buffer.from(`${key}:${creds.apiSecret ?? ""}`).toString("base64")}`;
}

async function call<T>(
  base: string, path: string, creds: Credentials, style: AuthStyle, tries = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    /* Each attempt has its own deadline, body read included, so a retry after a 429
       is not timed against the wait that preceded it. */
    const { res, text } = await bounded("Trading 212", async (signal) => {
      const res = await fetch(`${base}${path}`, {
        headers: { Authorization: authHeader(creds, style), Accept: "application/json" },
        signal,
      });
      return { res, text: await res.text() };
    });

    // A rate limit is not a failure — it is an instruction to wait. Connecting
    // runs test() and then immediately syncs, so this fires routinely.
    if (res.status === 429 && attempt < tries) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 6000);
      continue;
    }

    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? `${res.status} — key rejected for ${path}`
          : `${res.status} on ${path}: ${text.slice(0, 160)}`,
      );
    }
    return JSON.parse(text) as T;
  }
}

type T212Position = {
  instrument: { ticker: string; name?: string; isin?: string; currency?: string };
  quantity: number;
  currentPrice: number;
  averagePricePaid: number;
  createdAt?: string;
  /** Everything here is already in the ACCOUNT's currency. */
  walletImpact?: {
    currency: string; totalCost: number; currentValue: number;
    unrealizedProfitLoss: number; fxImpact: number | null;
  };
};

type T212Order = {
  order?: {
    id?: number; ticker?: string; status?: string; side?: string;
    value?: number; filledValue?: number; currency?: string; createdAt?: string;
    instrument?: { ticker?: string; name?: string; isin?: string };
  };
  fill?: {
    id?: number; quantity?: number; price?: number; filledAt?: string;
    walletImpact?: { currency?: string; netValue?: number; fxRate?: number };
  };
};

type T212Dividend = {
  ticker: string;
  instrument?: { ticker: string; name?: string; isin?: string };
  reference?: string;
  quantity: number;
  amount: number;
  currency?: string;
  amountInEuro?: number;
  paidOn: string;
  type?: string;
};

/** Establish which auth style works, and return the positions it fetched. */
async function connect(creds: Credentials): Promise<{
  base: string; style: AuthStyle; positions: T212Position[];
}> {
  const base = creds.environment === "demo" ? DEMO : LIVE;
  const errors: string[] = [];
  for (const style of ["basic", "raw"] as const) {
    try {
      const positions = await call<T212Position[]>(base, "/equity/positions", creds, style);
      if (Array.isArray(positions)) return { base, style, positions };
      errors.push(`${style}: expected a list, got ${typeof positions}`);
    } catch (e) {
      /* No answer says nothing about the key, so asking again under the other style
         would only double the wait. */
      if (e instanceof SourceUnreachable) throw e;
      errors.push(`${style}: ${e instanceof Error ? e.message : String(e)}`);
      await sleep(5200);   // positions is limited to 1 req/5s
    }
  }
  throw new Error(`Could not read positions.\n  ${errors.join("\n  ")}`);
}

/** Account-currency value of a position, or undefined when T212 did not say. */
const eurValue = (p: T212Position) => p.walletImpact?.currentValue;
const eurCost = (p: T212Position) => p.walletImpact?.totalCost;

export const trading212Adapter: SourceAdapter = {
  id: "trading212",
  name: "Trading 212",
  kind: "api",
  category: "broker",
  /* TWELVE WORDS, AND IT WAS FORTY-FIVE. This description and bunq's were 65 of the
     172 words the Connections reading put above the fold, and both spent them
     restating the capability badges rendered beside them — "accounts",
     "transactions", "holdings", "incremental" — in prose. The ADR names this pair
     specifically: all of the developer-facing copy that rendered on that reading
     came from the two API adapters, while five file adapters' plain-English export
     instructions rendered nowhere. What is left is the one thing the badges cannot
     say, which is that this Source arrives already priced. */
  description:
    "Positions and the full dividend history, priced by the broker — nothing to fill "
    + "in by hand.",
  setupHint:
    "Trading 212 app → Settings → API (Beta) → Generate API key. Enable at least " +
    "'portfolio' and 'history'; add 'account' too if you want the cash balance. " +
    "Invest and Stocks ISA accounts only — CFD accounts are not exposed by the API.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: "reports", incremental: false,
    /* #47. NET, AND SETTLED AS NET RATHER THAN DERIVED. The dividends endpoint
       carries `grossAmountPerShare` in the instrument's currency and no tax field
       at all, and its schema does not say whether `amount` is net (Trading 212's
       help centre says the tax is withheld before the credit). Computing the tax
       as quantity x gross per share x a rate Khipu picks, less `amount`, would be
       Khipu's arithmetic presented as the Source's fact, on a premise the Source
       never states; so no tax row is written and the lines that need the gross
       are withheld with this reason (docs/research/tax-germany-research.md
       § Sources). The CSV export carries a withholding column; it has no adapter yet.
       `breakdown` is moot while payments are net.
       A GERMAN PAYING AGENT FROM 5 JANUARY 2026, and not before: its help centre
       says it did not withhold German tax on stocks and ETFs for 2025, and from
       that day withholds it for German tax residents of Trading 212 EU, with a
       tax certificate the following year. */
    taxAtSource: { payments: "net", deductsFor: [{ country: "DE", from: "2026-01-05" }], breakdown: "itemised" },
  },
  backfill: {
    speed: "slow",
    note:
      "Trading 212 caps dividend history at six requests a minute and offers no date filter, " +
      "so a full pull walks everything and takes a few minutes. Leave the tab open.",
  },
  credentialFields: [
    { key: "apiKey", label: "API key", type: "secret", required: true,
      placeholder: "generated in the Trading 212 app",
      help: "Read-only usage — this app never places orders." },
    { key: "apiSecret", label: "API secret", type: "secret", required: false,
      help: "Only if your key came as a key/secret pair. Leave blank otherwise." },
    { key: "environment", label: "Environment", type: "text", required: false,
      options: ["live", "demo"], help: "'demo' to test against paper trading first." },
  ],

  async test(creds: Credentials): Promise<TestResult> {
    try {
      const { style, positions } = await connect(creds);
      const value = positions.reduce((s, p) => s + (eurValue(p) ?? 0), 0);
      const unpriced = positions.filter((p) => eurValue(p) === undefined).length;
      return {
        ok: true,
        detail: `${positions.length} positions · €${Math.round(value).toLocaleString()} ` +
                `market value (auth: ${style})` +
                (unpriced ? ` · ${unpriced} without a converted value` : ""),
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },

  async fetch(creds: Credentials, opts: { since?: string } = {}): Promise<FetchResult> {
    const { base, style, positions } = await connect(creds);
    const warnings: string[] = [];
    const today = new Date().toISOString().slice(0, 10);

    const holdings: RawHolding[] = positions
      // A position with no name cannot be stored or reasoned about. Drop it
      // loudly rather than letting a database constraint abort the import.
      .filter((p) => p.instrument?.ticker || p.instrument?.name)
      .map((p) => {
        const value = eurValue(p);
        const cost = eurCost(p);
        return {
          accountExternalId: "invest",
          name: p.instrument.name || p.instrument.ticker,
          isin: p.instrument.isin,
          // `value` is the cost base by convention across all adapters, so that
          // an unpriced source and a priced one mean the same thing by the same
          // field. Market value lives in its own field.
          value: cost ?? value ?? 0,
          shares: p.quantity,
          costBasis: cost,
          marketValue: value,
          marketValueAsOf: value !== undefined ? today : undefined,
          // Carries the exchange: VWCEd_EQ is Xetra, VUSAl_EQ is London.
          symbolHint: p.instrument.ticker,
          assetClass: undefined,
        };
      });

    const dropped = positions.length - holdings.length;
    if (dropped) warnings.push(`${dropped} positions had no instrument name and were skipped.`);

    let cash: number | undefined;
    try {
      await sleep(5200);      // account summary is limited to 1 req/5s
      const summary = await call<{ free?: number; total?: number; cash?: number }>(
        base, "/equity/account/cash", creds, style,
      );
      cash = summary.free ?? summary.cash ?? summary.total;
    } catch (e) {
      /* A stall is not a missing scope: it fails the sync, as it does in connect(). */
      if (e instanceof SourceUnreachable) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(
        /40[13]/.test(msg)
          ? "Cash balance not readable — the API key lacks the 'account' scope. " +
            "Positions imported fine; regenerate the key with that scope to include cash."
          : `Could not read the cash balance (${msg}). Positions were still imported.`,
      );
    }

    // Dividends are paginated with an opaque cursor, newest first, and there is
    // no date filter — the only way to bound the walk is to stop once a page
    // predates the requested window. A routine 90-day sync therefore costs one
    // request; a full backfill walks until the history runs out.
    const transactions: RawTransaction[] = [];
    let path: string | null = "/equity/history/dividends?limit=50";
    let pages = 0, reachedWindow = false;
    try {
      while (path && pages < MAX_DIVIDEND_PAGES && !reachedWindow) {
        await sleep(pages === 0 ? 10_000 : 10_500);   // 6 req/min
        const page: { items?: T212Dividend[]; nextPagePath?: string | null } =
          await call(base, path, creds, style);
        pages++;
        const oldest = page.items?.at(-1)?.paidOn.slice(0, 10);
        if (opts.since && oldest && oldest < opts.since) reachedWindow = true;
        for (const d of page.items ?? []) {
          const label = d.instrument?.name || d.instrument?.ticker || d.ticker;
          transactions.push({
            externalId: d.reference ?? `div-${d.ticker}-${d.paidOn}`,
            accountExternalId: "invest",
            date: d.paidOn.slice(0, 10),
            // `amountInEuro` is the settled figure; `amount` can be the gross
            // in the instrument's own currency.
            amount: Math.abs(d.amountInEuro ?? d.amount),
            currency: "EUR",
            description: `Dividend ${label}`,
            counterparty: label,
            counterpartyIban: null,
            /* #47: what it was paid on, so a Tax pack can tell a fund's
               distribution from a share's dividend. */
            ...(d.instrument?.isin ? { paidOnIsin: d.instrument.isin } : {}),
          });
        }
        // The cursor URL comes back absolute-ish ("/api/v0/..."); strip the
        // prefix the base already carries.
        path = page.nextPagePath ? page.nextPagePath.replace(/^\/api\/v0/, "") : null;
      }
      if (path && !reachedWindow) {
        warnings.push(
          `Dividend history stopped after ${transactions.length} payments — the ` +
          `${MAX_DIVIDEND_PAGES}-page ceiling. Older payments were not imported.`,
        );
      }
    } catch (e) {
      /* A stall partway through would import part of the history and blame the key's scope. */
      if (e instanceof SourceUnreachable) throw e;
      warnings.push(
        `Dividend history incomplete after ${transactions.length} payments ` +
        `(${e instanceof Error ? e.message : e}). The key may lack the 'history' scope.`,
      );
    }

    // Filled orders. These are what make a real return figure possible: without
    // the trade history you can only value TODAY's shares against past prices,
    // which is a backtest of the current portfolio, not what actually happened.
    let orderPath: string | null = "/equity/history/orders?limit=50";
    let orderPages = 0, ordersDone = false, orderCount = 0;
    try {
      while (orderPath && orderPages < MAX_ORDER_PAGES && !ordersDone) {
        await sleep(orderPages === 0 ? 1200 : 10_500);
        const page: { items?: T212Order[]; nextPagePath?: string | null } =
          await call(base, orderPath, creds, style);
        orderPages++;
        const items = page.items ?? [];
        const oldest = (items.at(-1)?.fill?.filledAt ?? items.at(-1)?.order?.createdAt)?.slice(0, 10);
        if (opts.since && oldest && oldest < opts.since) ordersDone = true;

        for (const row of items) {
          const o = row.order, f = row.fill;
          if (!o || !f?.quantity) continue;                 // unfilled or cancelled
          if (o.status && o.status !== "FILLED") continue;
          const when = (f.filledAt ?? o.createdAt ?? "").slice(0, 10);
          if (!when) continue;

          const isBuy = (o.side ?? "BUY").toUpperCase() === "BUY";
          const label = o.instrument?.name || o.instrument?.ticker || o.ticker;
          // `walletImpact.netValue` is already in the account currency, which is
          // the only figure that can be summed with the rest of the portfolio.
          const eur = Math.abs(f.walletImpact?.netValue ?? o.filledValue ?? o.value ?? 0);
          if (!eur) continue;

          transactions.push({
            externalId: `order-${f.id ?? o.id}`,
            accountExternalId: "invest",
            date: when,
            amount: isBuy ? -eur : eur,
            currency: f.walletImpact?.currency ?? o.currency ?? "EUR",
            // The leading BUY/SELL is a label, NOT a signal anything keys on: no
            // seed rule matches it (this comment used to say one did, and it was
            // false). What keeps a SELL's proceeds out of income is `movement`:
            // the income queries require `movement is null`.
            description: `${isBuy ? "BUY" : "SELL"} ${label} ${f.quantity} @ ${f.price ?? "?"}`,
            counterparty: label,
            counterpartyIban: null,
            securityIsin: o.instrument?.isin,
            // T212 ALREADY signs the fill quantity: negative on a sell. Applying
            // our own sign on top double-negates, turning every disposal into a
            // purchase — which inflated the reconstructed position of every
            // instrument that had ever been sold (Vanguard S&P 500 read 506
            // shares against an actual 204). The identical mistake is documented
            // in the Trade Republic adapter; it was reintroduced here.
            quantity: f.quantity,
            pricePerShare: f.price,
            movement: "trade",
          });
          orderCount++;
        }
        orderPath = page.nextPagePath ? page.nextPagePath.replace(/^\/api\/v0/, "") : null;
        if (orderPath && !orderPath.startsWith("/")) orderPath = `/equity/history/orders?${orderPath}`;
      }
      if (orderPath && !ordersDone) {
        warnings.push(
          `Order history stopped after ${orderCount} fills — the ${MAX_ORDER_PAGES}-page ` +
          `ceiling. Returns computed from a partial trade history understate how long the ` +
          `money has been invested.`,
        );
      }
    } catch (e) {
      /* A stall on page N would leave returns and lots computed from a truncated trade history. */
      if (e instanceof SourceUnreachable) throw e;
      warnings.push(
        `Order history incomplete after ${orderCount} fills ` +
        `(${e instanceof Error ? e.message : e}).`,
      );
    }

    /* A SPLIT IS THE PRICE FEED'S TO APPLY (ADR-0018). Trading 212 books one as an
       ordinary SELL of the old shares and BUY of the new, same day, equal cash —
       seen in testing as a position read 8.62 against the broker's
       4.35, a phantom disposal and a critical reconciliation signal. The shape is
       the whole test here (`lib/splits.ts` § pairSplitLegs, the same one the
       readers use for pairs already stored); the pair is dropped and named, never
       emitted. It is a fill pair, so only order rows are looked at. */
    const byInstrumentDay = new Map<string, RawTransaction[]>();
    for (const t of transactions) {
      if (!t.externalId.startsWith("order-") || !t.quantity) continue;
      const key = `${t.securityIsin ?? t.counterparty}|${t.date}`;
      byInstrumentDay.set(key, [...(byInstrumentDay.get(key) ?? []), t]);
    }
    const droppedLegs = new Set<RawTransaction>();
    const droppedNames: string[] = [];
    for (const legs of byInstrumentDay.values()) {
      for (const { sell, buy, ratio } of pairSplitLegs(legs.map((t) => ({
        t, quantity: t.quantity!, amount: t.amount, currency: t.currency,
      })))) {
        droppedLegs.add(sell.t); droppedLegs.add(buy.t);
        droppedNames.push(`${sell.t.counterparty} ${splitRatioLabel(ratio)} on ${sell.t.date}`);
      }
    }
    if (droppedLegs.size) {
      for (let i = transactions.length - 1; i >= 0; i--) {
        if (droppedLegs.has(transactions[i]!)) transactions.splice(i, 1);
      }
      warnings.push(
        `${droppedNames.length === 1 ? "1 split pair" : `${droppedNames.length} split pairs`} ` +
        `dropped (${droppedNames.join(", ")}). Splits come from the price feed and never ` +
        `from a Statement, so applying them here too would restate the position twice.`,
      );
    }

    return {
      accounts: [{
        externalId: "invest", name: "Trading 212 Invest", kind: "brokerage",
        currency: "EUR", balance: cash, iban: null,
      }],
      transactions, holdings, warnings,
    };
  },
};
