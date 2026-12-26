import { memo } from "@/lib/cache";
import type { Scope } from "@/lib/scope";
import { getFinanceData } from "@/db/queries";
import { getProfile } from "@/lib/profile";
import { analysePortfolio } from "@/lib/portfolio";
import { netWorth, portfolioHoldings, sumInBase } from "@/lib/selectors";
import { baselineFor, YEAR_WINDOW } from "@/lib/baseline-read";
import { healthScore, type HealthScore } from "@/lib/health-score";
import type { HealthScorePoint } from "@/domain/health-scores";

/* ---------------------------------------------------------------------------
   The health score, fed from the database — and its daily snapshot.

   READ ON THE PAGE, WRITTEN BY EVENTS. `scoreFor` works the score out from
   data the overview has already loaded (the baseline, the accounts, the
   portfolio), memoised on the request, so the figure on screen can never be
   older than its inputs. `recordHealthScore` stores the same figure as today's
   snapshot, and is called by the events that change those inputs — an
   import, a sync and the daily trigger — which is what the trend is drawn
   from. (Advice wrote one too, until #174 removed it; old rows may still say
   `advice` as their trigger.) ADR-0008 is the rule; `lib/health-score.ts` is the formula.

   A PENSION IS EVIDENCED, NOT ASSUMED. A pension account or a reported
   pension counts as held; investing filed under a category whose name says
   pension (in English or German, since a reader's bank may speak it) counts as
   contributing. Neither found is "none on record", never "none".
--------------------------------------------------------------------------- */

/** Category names that mean money went into a pension. */
const PENSION_CATEGORY = /pension|rente|riester|r[uü]e?rup|altersvorsorge|retirement/i;

export function scoreFor(scope: Scope): Promise<HealthScore> {
  return memo(`health-score:${scope.userId}`, async () => {
    const [{ baseline }, d, profile] = await Promise.all([
      baselineFor(scope), getFinanceData(scope, { periods: YEAR_WINDOW }), getProfile(scope),
    ]);
    const prefs = profile.preferences;
    const y = baseline.year;
    const nw = netWorth(d);
    const pf = analysePortfolio(portfolioHoldings(d));

    const yearIds = new Set(y?.ids ?? []);
    const contributing = d.periods.some((p) => yearIds.has(p.id)
      && p.lines.some((l) => l.bucket === "invest" && l.amount > 0 && PENSION_CATEGORY.test(l.category)));

    return healthScore({
      months: y?.months ?? 0,
      income: y?.income ?? 0, fixed: y?.fixed ?? 0, variable: y?.variable ?? 0, invest: y?.invest ?? 0,
      investedMonths: y?.investedMonths ?? 0,
      netSales: y?.netSales,
      ownTransfers: y?.ownTransfers,
      ownGapMonths: y?.ownGapMonths,
      /* Current accounts and cash on hand; savings accounts alone are the
         emergency fund — the owner's decision, so a large current account is
         not counted as money set aside. */
      checking: sumInBase(d.accounts.filter((a) => a.kind === "checking" || a.kind === "cash")).total,
      savings: sumInBase(d.accounts.filter((a) => a.kind === "savings")).total,
      emergencyMonths: prefs.emergencyMonths,
      targetInvestRate: prefs.targetSavingsRate,
      pension: { held: nw.pensions, contributing },
      classes: [
        { label: "Cash", value: nw.liquid },
        { label: "Property", value: nw.property },
        { label: "Pension", value: nw.pensions },
        ...pf.byAssetClass.map((a) => ({ label: a.label, value: a.value })),
      ].filter((x) => x.value > 0),
      currency: profile.currency,
    });
  });
}

/**
 * Store today's score as its snapshot. Never throws: the snapshot is a
 * convenience for the trend, and the import or sync that called it is the job.
 */
export async function recordHealthScore(scope: Scope, trigger: "sync" | "import" | "daily") {
  try {
    const s = await scoreFor(scope);
    await scope.store.healthScores.record({
      day: new Date().toISOString().slice(0, 10),
      score: s.score, measurable: s.measurable,
      breakdown: JSON.stringify(s.checks.map(({ id, points, max }) => ({ id, points, max }))),
      trigger,
    });
  } catch { /* the trend misses a point; nothing else does */ }
}

/** The daily trigger: record one snapshot a day if nothing has yet. */
export async function recordDailyScore(scope: Scope) {
  if (await scope.store.healthScores.has(new Date().toISOString().slice(0, 10))) return;
  await recordHealthScore(scope, "daily");
}

/** Snapshots over the last year, oldest first, for the trend. */
export function scoreHistory(scope: Scope): Promise<HealthScorePoint[]> {
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  /* A FAILED READ IS NO HISTORY, NOT A BROKEN PAGE. The trend is a
     convenience on the overview; a database the migration has not reached yet
     (`/ready` reports that one) must still show the score itself. */
  return memo(`health-history:${scope.userId}`,
    () => scope.store.healthScores.history(since).catch(() => []));
}
