import { col, date, num, parseCsv, type Row } from "../csv";
import { ISIN } from "../positions";
import type { FetchResult, RawAccount, RawHolding, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   Khipu pension CSV — a Funded pension the reader types in (khipu-private#62).

   THERE IS NO PROVIDER HERE, AND THAT IS THE DESIGN. Pension providers publish
   no export worth parsing and no two agree, so Khipu defines its own format and
   the reader fills it in from the statement their provider sends. The template
   is a file in `public/` (`TEMPLATE_HREF`), reachable from the import screen and
   kept byte-equal to `TEMPLATE_CSV` below by a test.

   ONE ROW PER FUND HELD.

     plan         the pension's name. It BECOMES THE ACCOUNT, kind `pension`,
                  so two plans in one file are two accounts.
     isin         identifies the fund and is what the price providers resolve.
     fund         the fund's name, as the provider prints it.
     units        units held, as of `as_of`.
     as_of        YYYY-MM-DD the unit count was true on.
     currency     the plan's currency; one per plan.
     cost_basis   REQUIRED. What was paid in for this fund, in `currency`.

   THE ACCOUNT CARRIES NO BALANCE, AND THIS IS THE POINT OF THE FILE. `netWorth`
   counts a pension account's balance as uninvested cash inside the wrapper, and
   its holdings separately; writing the policy value into the balance AND the
   funds as holdings would count the pot twice inside one account, with nothing
   in the selector able to tell (see `PENSION_ACCOUNT_KINDS`). The funds are the
   whole of what this file says, so `balances` is `false` and `balance` is never
   set.

   IDENTITY, SO A RE-UPLOAD DOES NOT DOUBLE COUNT. The account's external id is a
   slug of the plan name, so the same plan in a later file is the same account.
   There are no transactions and so nothing to dedupe on `(account_id,
   external_id)`; holdings are a SNAPSHOT, which is `holdings: "reports"` — the
   importer replaces them per account, so a fund missing from the next file has
   been sold or switched, and the preview shows it as `removed`. (`"derives"` is
   for an adapter reconstructing positions from history and would have the
   importer ignore this file's list.)

   `cost_basis` IS REQUIRED, AND A BLANK ROW IS REFUSED, NOT STORED AS 0.
   `holdings.value` is NOT NULL in both schemas and is the cost basis; a blank
   written as 0 would read as "paid nothing" and put the fund in net worth at
   zero, a figure that is confidently wrong rather than unknown. Changing the
   column to nullable would reach every reader of `value` across the app, so the
   adapter refuses the row instead and tells the reader what to fill in. Writing
   the units' market value there would file a valuation as a cost, the conflation
   the project forbids, so that is not the way out either. An explicit `0` is
   accepted: that is a statement, where a blank is an absence.
--------------------------------------------------------------------------- */

export const TEMPLATE_HREF = "/templates/khipu-pension.csv";
export const TEMPLATE_FILE_NAME = "khipu-pension.csv";

/** The header, in the order the template writes it. */
export const COLUMNS = ["plan", "isin", "fund", "units", "as_of", "currency", "cost_basis"] as const;

/** One clearly fake row, so the shape is visible. The ISIN is not a real fund. */
export const TEMPLATE_CSV =
  `${COLUMNS.join(",")}\n` +
  "Example pension plan,XX0000000000,Example world equity fund,123.456,2026-01-31,EUR,4500.00\n";

/** A unit count older than this may have moved since: contributions buy units monthly. */
const STALE_DAYS = 95;

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const khipuPensionAdapter: SourceAdapter = {
  id: "khipu-pension",
  name: "Pension (Khipu CSV)",
  kind: "csv",
  // Khipu's own template, filled in from any provider's statement: no country.
  country: null,
  formats: ["csv"],
  category: "pension",
  description:
    "A pension's funds, from a CSV you fill in. One row per fund; each plan becomes a " +
    "pension account whose funds are priced like any other holding.",
  setupHint:
    "Download the template, fill in one row per fund from your provider's statement " +
    "(every column, cost_basis included: a row without it is refused), " +
    "then drop it here. Upload a new file whenever the values change: it replaces the " +
    "funds listed for each plan, so a fund you leave out is treated as sold.",
  template: { href: TEMPLATE_HREF, fileName: TEMPLATE_FILE_NAME, label: "Download the template" },
  capabilities: {
    accounts: true, transactions: false, balances: false, holdings: "reports", incremental: false,
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    const first = head.split(/\r?\n/, 1)[0]!.toLowerCase().replace(/[^a-z0-9_,;\t|]/g, "");
    return ["plan", "isin", "units", "as_of"].every((c) => first.split(/[,;\t|]/).includes(c));
  },

  async parse(content: Buffer): Promise<FetchResult> {
    const { rows } = parseCsv(content.toString("utf8"));
    const warnings: string[] = [];
    if (!rows.length) {
      return { accounts: [], transactions: [], holdings: [], warnings: ["Empty file."] };
    }

    const accounts = new Map<string, RawAccount>();
    const holdings = new Map<string, RawHolding>();
    const today = Date.now();
    let stale = 0;

    rows.forEach((r: Row, i) => {
      const line = i + 2;                                      // header is line 1
      const plan = (col(r, "plan") ?? "").trim();
      const isin = (col(r, "isin") ?? "").trim().toUpperCase();
      const fund = (col(r, "fund", "name") ?? "").trim();
      const units = num(col(r, "units"));
      const asOf = date(col(r, "as_of", "asof"));
      const currency = (col(r, "currency") ?? "").trim().toUpperCase();
      const cost = num(col(r, "cost_basis", "costbasis"));

      const problem =
        !plan ? "no plan name"
        : !ISIN.test(isin) ? `"${isin}" is not an ISIN`
        : units === undefined || units < 0 ? "units is missing or negative"
        : !asOf ? "as_of is not a date"
        : !/^[A-Z]{3}$/.test(currency) ? "currency is not a 3-letter code"
        : cost === undefined
          ? "cost_basis is blank: fill in what was paid in for this fund (a blank would be stored as 0 and the fund would count for nothing)"
        : null;
      if (problem) { warnings.push(`Line ${line} skipped: ${problem}.`); return; }

      const accountId = `pension-${slug(plan)}`;
      const account = accounts.get(accountId);
      if (account && account.currency !== currency) {
        warnings.push(`Line ${line} skipped: ${plan} is in ${account.currency}, this row says ${currency}.`);
        return;
      }
      // NO `balance`: see the header. The funds are the whole statement.
      if (!account) accounts.set(accountId, { externalId: accountId, name: plan, kind: "pension", currency });

      if (Math.floor((today - Date.parse(asOf!)) / 86_400_000) > STALE_DAYS) stale++;

      const key = `${accountId}|${isin}`;
      const seen = holdings.get(key);
      if (seen) {
        // Two lines for one fund are added, and said so: the alternative is dropping one silently.
        seen.shares = (seen.shares ?? 0) + units!;
        seen.value += cost!;
        seen.costBasis = seen.value;
        warnings.push(`${plan} lists ${isin} twice; the units were added together.`);
        return;
      }
      holdings.set(key, {
        accountExternalId: accountId, name: fund || isin, isin, shares: units!,
        value: cost!, costBasis: cost,
      });
    });

    if (stale) {
      warnings.push(
        `${stale} row${stale === 1 ? " is" : "s are"} dated more than ${STALE_DAYS} days ago; ` +
        "units change with every contribution, so the count may be out of date.",
      );
    }
    return {
      accounts: [...accounts.values()], transactions: [], holdings: [...holdings.values()], warnings,
    };
  },
};
