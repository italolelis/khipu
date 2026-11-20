/* ---------------------------------------------------------------------------
   THE OVERVIEW AND THE FRAME, AS A SERVICE (khipu-private#258, ADR-0009). What the dashboard
   layout and the landing page read, which no feature's Service owned: they are
   the synthesis of all of them.

   `khipu.read`, THE PERMISSION THAT COVERS EVERY READ. The overview is signals
   over the whole ledger and the portfolio, and a narrower Permission would let a
   token read through it what it was refused through the accounts (the same
   argument `getAdvice` makes).    They are not routes of their own: the overview is a screen. What an agent needs
   from it is served by `GET /signals` and `GET /cash-position` (`services/cashflow.ts`,
   the same `computeSignals` and cash position the overview embeds), and the rest
   from the feature reads. `sessionOnly` is reserved for ADR-0010's three groups
   (token management, Auth0 account security, credential storage); these are on
   `UI_ONLY` in the parity test with their reasons instead.

   NOTHING IS CACHED HERE. `computeOverview` and `computeSignals` memoise their
   PROMISE per request (`lib/cache.ts`), so the overview and the signals rail
   joining the same read is theirs, and a cross-request cache is the trap
   AGENTS.md warns about.
--------------------------------------------------------------------------- */
import { getDbStats } from "@/db/queries";
import { onboarding, type Onboarding } from "@/lib/onboarding";
import { getProfile, type Profile } from "@/lib/profile";
import { computeOverview } from "@/lib/signals";
import { incomeFlowRead } from "@/lib/income-flow-read";
import type { IncomeFlows } from "@/lib/income-flow";
import { moneyFlowWindow, type MoneyFlowWindow } from "@/lib/money-flow-read";
import { defineOperation, type Ctx } from "./operation";

export type Overview = Awaited<ReturnType<typeof computeOverview>>;
export type { Onboarding };

/** The overview's six answers, ranked. */
export const getOverview = defineOperation({
  name: "getOverview",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Overview> => computeOverview(ctx.scope),
});

export type { MoneyFlowWindow };

/**
 * One timeframe of the overview's money flow: the window a query names, its
 * totals and its two charts, and the picker's calendar. Read when the window is
 * picked, never shipped ahead (`lib/money-flow-read.ts`).
 */
export const getMoneyFlow = defineOperation({
  name: "getMoneyFlow",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, input: { query: Record<string, string | string[] | undefined> }): Promise<MoneyFlowWindow> =>
    moneyFlowWindow(ctx.scope, input.query),
});

export type { IncomeFlows };
export { parseIncomeChoice } from "@/lib/income-flow";

/**
 * Income by stream and the cash-flow chain over year to date, last month and the
 * monthly average (khipu-private#420): all three windows, because a switch between them is a
 * state change in the browser. Closed months only.
 */
export const getIncomeFlow = defineOperation({
  name: "getIncomeFlow",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<IncomeFlows> => incomeFlowRead(ctx.scope),
});

/** Where a new reader is in getting set up. */
export const getOnboarding = defineOperation({
  name: "getOnboarding",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Onboarding> => onboarding(ctx.scope),
});

export type Frame = { stats: Awaited<ReturnType<typeof getDbStats>>; profile: Profile };

/** What the chrome around every dashboard route needs: the counts behind the Sync button, and the profile. */
export const getFrame = defineOperation({
  name: "getFrame",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Frame> => {
    const [stats, profile] = await Promise.all([getDbStats(ctx.scope), getProfile(ctx.scope)]);
    return { stats, profile };
  },
});
