/* ---------------------------------------------------------------------------
   NET WORTH, AS A SERVICE (ADR-0009). The second read moved onto the layer, and
   the first FIGURE: the page and `GET /net-worth` call the same Operation, so a
   screen and an agent cannot disagree about what the owner is worth.

   `getNetWorth` RETURNS THE DOMAIN, NOT THE WIRE. It hands over `netWorth(data)`
   (the one function that decides what is in a total) and the read model the page
   renders the rest from. Turning those into KNOWN or WITHHELD figures is the
   API handler's job, because "withheld" is a decision about what to SAY and the
   page already says it its own way (`Hero`'s `withheld`). The decision of WHEN a
   total is unknowable is made once, in `figures` below, which both could call.

   TWO OPERATIONS, because the page needs two things the API does not. Equity and
   the living-cost baseline feed notices and the runway on the screen; computing
   them for every API caller would spend a request on figures the response never
   carries. They are a separate read so the API's one stays cheap.

   PERMISSION. `khipu.accounts.read`, as the ticket named. It is a looser fit than
   it looks: the total also sums holdings, property and loans, so a token holding
   only the accounts Permission reads a figure that includes them. ADR-0010 has no
   Permission that means "several resources", and inventing one here would be a
   decision about the Permission model made inside a figure ticket; the spec says
   so on the operation, and the cost is a total, not the rows behind it.
--------------------------------------------------------------------------- */
import { getFinanceData } from "@/db/queries";
import { baselineFor } from "@/lib/baseline-read";
import { equityPresentation } from "@/lib/equity-present";
import { netWorth } from "@/lib/selectors";
import { today } from "@/lib/subscriptions/cadence";
import type { FinanceData } from "@/lib/schema";
import { defineOperation, type Ctx } from "./operation";

export type NetWorthData = {
  /** The reporting currency every total is in. */
  currency: string;
  netWorth: ReturnType<typeof netWorth>;
  /** The read model the page renders the rest of its sections from. */
  data: FinanceData;
  /** Whether anything at all is recorded; with nothing, no total can be stated. */
  empty: boolean;
};

/** The total, how it was built, and the read model behind the page. */
export const getNetWorth = defineOperation({
  name: "getNetWorth",
  permission: "khipu.accounts.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<NetWorthData> => {
    const data = await getFinanceData(ctx.scope);
    return {
      currency: data.meta.currency,
      netWorth: netWorth(data),
      data,
      /* Pensions and loans count as records too: a reader with only a mortgage
         has a net worth, and "nothing recorded" would be a lie about them. */
      empty: !data.accounts.length && !data.holdings.length && !data.properties.length
        && !data.pensions.length && !data.loans.length,
    };
  },
});

/**
 * What only the Net worth page shows beside the total: the living-cost baseline
 * for the runway, and what employer equity comes to. Neither is in any total.
 * See the page for why equity is named and never counted.
 */
export const getNetWorthExtras = defineOperation({
  name: "getNetWorthExtras",
  permission: "khipu.accounts.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void) => {
    const [equity, { baseline }] = await Promise.all([
      equityPresentation(ctx.scope, today()), baselineFor(ctx.scope),
    ]);
    return {
      baselineLiving: baseline.metrics ? baseline.metrics.fixed + baseline.metrics.variable : undefined,
      equity: {
        scenario: equity.total,
        withheld: equity.withheldReason,
        grants: equity.grants.length,
        /* ALREADY IN THE TOTAL, AS CASH. A payout that arrived is a bank
           balance, and the page has been counting it all along — saying so is
           what stops the exclusion reading as "your equity has paid you
           nothing". */
        realised: equity.realised.total,
        owed: equity.owed.total,
      },
    };
  },
});
