/* ---------------------------------------------------------------------------
   THE OVERVIEW AND THE FRAME, AS A SERVICE (khipu-private#258, ADR-0009). What the dashboard
   layout and the landing page read, which no feature's Service owned: they are
   the synthesis of all of them.

   `khipu.read`, THE PERMISSION THAT COVERS EVERY READ. The overview is signals
   over the whole ledger and the portfolio, and a narrower Permission would let a
   token read through it what it was refused through the accounts (the same
   argument `getAdvice` made, before #174 removed it).    THE OVERVIEW IS `GET /overview` (#201), for an app that draws the same screen:
   `getOverview` with `getMoneyFlow`'s default window beside it, less the health
   score. The frame is chrome, on `UI_ONLY` in the parity test with its reason.

   NOTHING IS CACHED HERE. `computeOverview` and `computeSignals` memoise their
   PROMISE per request (`lib/cache.ts`), so the overview and the signals rail
   joining the same read is theirs, and a cross-request cache is the trap
   AGENTS.md warns about.
--------------------------------------------------------------------------- */
import { getDbStats } from "@/db/queries";
import { accountDirectory, staleSourceFreshness } from "@/lib/accounts";
import { staleThresholdsOf } from "@/lib/preferences";
import { attentionOf } from "@/lib/attention";
import { memo } from "@/lib/cache";
import { onboarding, type Onboarding } from "@/lib/onboarding";
import type { RailCounts } from "@/lib/navigation";
import type { PaletteDirectory } from "@/lib/command-palette";
import { getProfile, type Profile } from "@/lib/profile";
import { computeOverview } from "@/lib/signals";
import { moneyFlowWindow, type MoneyFlowWindow } from "@/lib/money-flow-read";
import { InvalidMonthRange, monthRange } from "@/lib/month-range";
import { DEFAULT_CHOICE, parseChoice, PRESET_LABEL, type PeriodChoice, type PresetKey } from "@/lib/overview-period";
import { asPrinted, monthPace, windowFlow, type MoneyFlow } from "@/lib/pillars";
import { defineOperation, type Ctx } from "./operation";
import { reviewQueueCount } from "./review";

export type Overview = Awaited<ReturnType<typeof computeOverview>>;
export type { Onboarding };
/** The page's two judgements on the overview's figures, for `GET /overview` to make the same ones. */
export { attentionOf, monthPace };

/** The overview's six answers, ranked. */
export const getOverview = defineOperation({
  name: "getOverview",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Overview> => computeOverview(ctx.scope),
});

export type { MoneyFlowWindow, PresetKey };

/** Every preset a window can be picked by. */
export const MONEY_FLOW_PRESETS = Object.keys(PRESET_LABEL) as PresetKey[];

export type MoneyFlowRead = MoneyFlowWindow & {
  flow: MoneyFlow; investTarget: number; currency: string;
  /** `flow` in the whole units the tiles print; absent when there is nothing to measure. */
  printed?: ReturnType<typeof asPrinted>;
};

/**
 * Which window. `query` is A LINK'S OWN PARAMETERS, read leniently: anything unreadable is the
 * default window, and a range longer than the reach is what of it can be read. The other form is
 * A CALLER ASKING, held to `monthRange`: it is refused rather than handed another window.
 */
export type MoneyFlowInput =
  | { query: Record<string, string | string[] | undefined> }
  | { period?: PresetKey; from?: string; to?: string };

function choiceOf(input: MoneyFlowInput): PeriodChoice {
  if ("query" in input) return parseChoice(input.query);
  const { period, from, to } = input;
  if (period !== undefined && (from !== undefined || to !== undefined)) {
    throw new InvalidMonthRange("Give `period`, or `from` and `to`, not both.");
  }
  return monthRange(from, to) ?? (period !== undefined ? { preset: period } : DEFAULT_CHOICE);
}

/**
 * One timeframe of the overview's money flow: the window the input names, its
 * totals and its two charts, and the picker's calendar. Read when the window is
 * picked, never shipped ahead (`lib/money-flow-read.ts`).
 *
 * With it, what the tiles print from that window: the typical month against the reader's
 * investing target (`flow`), in their reporting `currency`.
 */
export const getMoneyFlow = defineOperation({
  name: "getMoneyFlow",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, input: MoneyFlowInput): Promise<MoneyFlowRead> => {
    const [window, profile] = await Promise.all([moneyFlowWindow(ctx.scope, choiceOf(input)), getProfile(ctx.scope)]);
    const investTarget = profile.preferences.targetSavingsRate;
    const flow = windowFlow(window.resolved, window.view.year, investTarget);
    return {
      ...window, investTarget, currency: profile.currency, flow,
      ...(flow.kind === "known" ? { printed: asPrinted(flow) } : {}),
    };
  },
});

/** Where a new reader is in getting set up. */
export const getOnboarding = defineOperation({
  name: "getOnboarding",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Onboarding> => onboarding(ctx.scope),
});

export type Frame = {
  stats: Awaited<ReturnType<typeof getDbStats>>;
  profile: Profile;
  /** What the rail counts (#102). Only what the frame's own reads can answer; see `RailCounts`. */
  counts: RailCounts;
  /** Accounts and Sources by name, for the command palette (#112). The stale count's own read, memoised. */
  directory: PaletteDirectory;
};

/**
 * What the chrome around every dashboard route needs: the counts behind the Sync
 * button, the profile, and the rail's Review count.
 *
 * THE STALE-SOURCES COUNT IS THE SECOND (#103), and it is `sourceFreshness` over the
 * accounts' newest days, the function the Sources hero reads, so the rail and the page
 * cannot disagree. Memoised per request like the Review count, keyed on the threshold
 * too because it is a preference the same request has already read.
 *
 * THE REVIEW COUNT IS ONE EXTRA READ HERE, NEVER ONE PER PAGE, and never a poll:
 * a client-side poll is a route handler, and a server action's reply re-renders
 * the page (AGENTS.md § Performance). It is `reviewQueueCount`, the same figure the
 * Transactions tab shows, memoised per request so that route does not pay twice.
 */
export const getFrame = defineOperation({
  name: "getFrame",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Frame> => {
    /* THE STALE READ IS IN THE PARALLEL GROUP, and not after it (#113 review): it waited for the
       profile only for the threshold, which `getProfile` returns, so the read is chained off
       that one promise and the other two reads do not queue behind it. */
    const profileRead = getProfile(ctx.scope);
    const [stats, profile, review, freshness, directory] = await Promise.all([
      getDbStats(ctx.scope), profileRead, reviewQueueCount(ctx.scope),
      profileRead.then((p) => {
        const t = staleThresholdsOf(p.preferences);
        return memo(`stale-sources:${ctx.scope.userId}:${t.sync}:${t.file}`, () => staleSourceFreshness(ctx.scope, t));
      }),
      accountDirectory(ctx.scope),
    ]);
    return { stats, profile, counts: { review: review.reviewCount, stale: freshness.stale.length }, directory };
  },
});
