import { convert, loadFxRates } from "@/lib/money/currency";
import { getProfile } from "@/lib/profile";
import type { Scope } from "@/lib/scope";
import { listEmployers, listGrants, type EmployerRow } from "@/lib/equity-records";
import {
  hasEnded, isPaid, mergeCurves, scenarioOf, valueOverTime,
  type Assumption, type CurvePoint, type Grant, type Scenario,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   What the Equity screens need, converted, and honest about what it cannot
   convert.

   IT CONVERTS HERE RATHER THAN IN THE VIEW, for the reason `property/present.ts`
   gives: converting in a client component would mean shipping the FX table to
   the browser. `baseValue` is null when no rate exists — never a silent 1:1,
   which is the assumption `lib/money/currency.ts` says in capitals it exists to
   kill and which property had reintroduced once already.

   AT THE RATE ON THE ASSUMPTION'S DATE, WHICH IS THE WHOLE POINT AND NOT TODAY'S.
   The non-negotiable in AGENTS.md — "convert FX at the date of the valuation" —
   exists because otherwise years of currency movement appear as investment
   performance. Here it would be worse than that: the Scenario is already a
   conditional figure, and converting it at today's rate would mix a guess about
   the company with a fact about a Tuesday, in one number, with only one of the
   two printed beside it.

   THE ASSUMPTION'S DATE, NOT THE GRANT'S. A grant awarded in 2021 priced by a
   2026 round is a 2026 claim about what a share is worth; converting it at 2021's
   rate would answer a question nobody asked.
--------------------------------------------------------------------------- */

/** One Grant, its Scenario in its own currency, and that figure in the reader's. */
export type ScenarioRow = {
  grant: Grant;
  scenario: Scenario;
  /**
   * `scenario.value` in the reporting currency.
   *
   * Null when the Scenario itself is withheld, AND null when no rate exists for
   * the grant's currency on the assumption's date. Those are different reasons
   * and `unconvertible` below is what tells them apart — a total that quietly
   * dropped a grant for want of a rate would be wrong by exactly that grant.
   */
  baseValue: number | null;
  /**
   * `scenario.ifYouStay` in the reporting currency.
   *
   * THE UNVESTED EQUIVALENT, WHICH khipu-private#46 PUTS ON THE VESTING READING and labels
   * conditional. It carries a SECOND assumption — that the reader stays — on top
   * of the price, so it is converted and carried separately and never added to
   * `baseValue`. Two guesses in one figure is the thing this section exists to
   * refuse.
   */
  baseIfYouStay: number | null;
};

export type EquityPresentation = {
  baseCurrency: string;
  employers: EmployerRow[];
  grants: Grant[];
  rows: ScenarioRow[];
  /** The Scenario total in the reporting currency, or null when nothing priced. */
  total: number | null;
  /** Grants the total is built from. */
  priced: number;
  /** Grants with no figure at all — no price, no schedule, or a currency clash. */
  withheld: number;
  /**
   * WHY there is no total, in the words of whatever decided to withhold it.
   *
   * FROM THE ROWS, NOT RE-DERIVED FROM COUNTS. The first version worked the reason
   * out from how many grants were withheld, and got it wrong in both directions:
   * a set of priced grants with no vesting schedules printed "needs a share
   * price" — telling the reader to enter one they had already entered — and a set
   * whose only problem was a missing FX rate blamed the schedules. AGENTS.md says
   * it in as many words: the reason "comes from whatever decided to withhold it".
   *
   * Null when the withheld rows disagree, because one of several reasons stated as
   * THE reason is the same lie in a smaller font. The hero then says so and points
   * at the reading where each row carries its own.
   */
  withheldReason: string | null;
  /**
   * What every Unit would come to, vested or not, in the reporting currency.
   *
   * NEVER SUMMED WITH `total`. See `baseIfYouStay`.
   */
  totalIfYouStay: number | null;
  /**
   * EVERY GRANT ON ONE AXIS, in the reporting currency.
   *
   * CONVERTED BEFORE IT IS SUMMED, and that order is the whole reason this lives
   * here rather than in `lib/equity.ts`. A dollar curve added to a euro one
   * produces a shape that means nothing and looks entirely fine, and the merge is
   * pure precisely so it cannot reach for a rate itself.
   *
   * IT COVERS THE SAME GRANTS `total` DOES, and no others. A curve drawn from
   * grants the headline total excluded would rise to an end value that disagreed
   * with the figure printed above it, and the reader would have no way to tell
   * which of the two was lying.
   */
  curve: CurvePoint[];
  /**
   * Grants the curve leaves out, and why. NAMED, NEVER SILENTLY DROPPED.
   *
   * The same rule `unconvertible` follows: a chart that quietly omitted a grant
   * would be wrong by exactly that grant, and a reader counting bars against the
   * table above has no way to find the difference.
   */
  curveExcluded: Array<{ id: number; employer: string; why: string }>;
  /**
   * What the grants IN the curve would come to if the reader stayed — the figure
   * the last bar ought to equal.
   *
   * IT EXISTS SO THE CARD CAN NOTICE WHEN IT DOES NOT. `totalIfYouStay` counts
   * every unit AWARDED; the curve can only draw units a schedule accounts for, and
   * a hand-typed plan entered short makes those two honestly different numbers.
   * Printing both and hoping nobody subtracts them is the disagreement AGENTS.md
   * says to surface. Null when nothing is drawn.
   */
  curveIfYouStay: number | null;
  /**
   * The same Scenario total, split by company.
   *
   * WHAT A ROW OF CARDS IS FOR. A single figure over three employers answers "how
   * much" and not "from where", and the reader's own grants sit under companies
   * whose prices are on file to very different degrees — one priced by a round
   * last week, one by a guess from 2023, one not at all. A per-company card can
   * say which; the total cannot.
   *
   * WITHHELD PER COMPANY, NOT DROPPED. An employer with no price on file gets a
   * null and its own reason, because "we could not price this one" is the
   * actionable half and a card missing from the row would just look like an
   * employer nobody had recorded.
   */
  /** The employer the page is scoped to, or null for all of them. */
  only: number | null;
  /** Its name, so a notice can say which without another lookup. */
  onlyName: string | null;
  byEmployer: Array<{
    id: number;
    name: string;
    /** For the logo. Fetched from this domain and nowhere else. */
    website: string | null;
    /** In the reporting currency, or null with a reason. */
    total: number | null;
    withheld: string | null;
    grants: number;
    /**
     * Every grant here has ended — bought out, cancelled or expired.
     *
     * A PAST EMPLOYER, AND THE CARD SAYS SO BY GOING QUIET. A nought against a
     * company that paid out a settlement reads as a loss unless something marks
     * it as finished, and a row of cards where the live ones and the closed ones
     * look identical makes the reader read every figure to find the two that
     * still matter.
     */
    settled: boolean;
  }>;
  /** Deposits a payout could be traced to. Offered rather than typed as an id. */
  candidates: LinkCandidate[];
  /** Grants that HAVE a figure which could not be converted. Named, never dropped. */
  unconvertible: Array<{ id: number; employer: string; currency: string; value: number }>;
  /**
   * WHAT EMPLOYER EQUITY HAS ACTUALLY PAID, traced to the deposits.
   *
   * THE ONE FULLY DEFENSIBLE EURO FIGURE IN THIS SECTION, and the one no
   * competitor reports — Secfi and Gaia are built for the company. Everything
   * else here rests on a price somebody guessed; this is money that arrived.
   *
   * KEPT APART FROM `total` IN THE TYPE, not merely on the screen. They must never
   * be added: one is conditional and one is history, and a single figure carrying
   * both would be the most misleading number this app could produce.
   */
  realised: {
    /** In the reporting currency. Null when nothing has been paid out at all. */
    total: number | null;
    /** How many payouts it covers. */
    count: number;
    /** How many of those trace to an imported deposit rather than the reader's word. */
    traced: number;
    /** Payouts whose currency had no rate on the day they arrived. Named, not dropped. */
    unconvertible: Array<{ id: number; employer: string; currency: string; amount: number }>;
  };
  /**
   * MONEY AGREED AND NOT YET PAID. Never added to `realised` or to `total`.
   *
   * Three kinds of number live in this section and the reader's own complaint was
   * that one figure mixed them: money in the bank, money contractually owed, and
   * money a share price might one day be worth. They are three because they are
   * three, and the hero shows the first.
   */
  owed: {
    /**
     * The GROSS still to come, in the reporting currency.
     *
     * Gross because that is all a future payout has: what lands is after tax, and
     * this app has no rate for that and will not invent one. The screen says the
     * word rather than showing a figure the reader will not receive.
     */
    total: number | null;
    count: number;
    /** The earliest date something is due, so a screen can say when. */
    nextOn: string | null;
  };
  /**
   * Gross minus net, across payouts that carry both. OBSERVED, NEVER COMPUTED.
   *
   * Not a tax figure — khipu-private#46 forbids those and this is not one. It is the
   * difference between two numbers the reader gave, reported so the gap between
   * what a letter promised and what a bank received is visible instead of
   * puzzling. Null when nothing on file states both.
   */
  withheldTax: number | null;
};

/** A deposit a payout could be traced to. */
export type LinkCandidate = {
  id: number;
  date: string;
  amount: number;
  /**
   * THE DEPOSIT'S OWN CURRENCY, because currency travels with every price. The
   * picker rendered these in the GRANT's currency, so a dollar-denominated grant
   * labelled the reader's euro deposits as dollars — a number that looks entirely
   * ordinary and means something else.
   */
  currency: string;
  description: string;
};

/**
 * Inflows nothing has claimed, newest first, for the link picker.
 *
 * UNCLAIMED ONLY, so the picker cannot offer a deposit another payout or a
 * property has already taken — the same rule the subscription picker keeps, and
 * for the same reason: refusing it on save while offering it two clicks earlier
 * is a form that wastes the reader's time to enforce a rule it knew about.
 *
 * INFLOWS ONLY, and internal transfers excluded. A payout is money arriving from
 * outside; a transfer between the reader's own accounts moved nothing.
 *
 * CAPPED, and the cap is generous rather than invisible: a reader linking a
 * tender is looking for one deposit among the large ones, not scrolling a year.
 */
function linkCandidates(scope: Scope): Promise<LinkCandidate[]> {
  /* THE QUERY MOVED TO `unclaimed-inflows.sql`, ONE FILE PER DIALECT, AND IT
     GAINED A TIEBREAK. It ordered on `a.date desc` alone, so two deposits on one
     day came back in whatever sequence each server produced — invisible on
     screen, and the one thing a parity suite comparing row for row cannot
     tolerate. `a.transaction_id desc` settles it; the `.sql` file argues the
     rest, including why `is_internal` and the peer id are both checked. */
  return scope.store.reports.unclaimedInflows();
}

/** The assumption for each employer, so a grant can find its own. */
function assumptions(employers: EmployerRow[]): Map<number, Assumption | null> {
  return new Map(employers.map((e) => [e.id, e.assumption]));
}

/**
 * Every Grant with its Scenario, converted, on a stated day.
 *
 * `asOf` IS AN ARGUMENT because everything downstream of it is. The server
 * resolves today once; see the note in `lib/equity.ts`.
 */
export async function equityPresentation(
  scope: Scope, asOf: string, only?: number | null,
): Promise<EquityPresentation> {
  /* FOUR READS IN PARALLEL, AND NOT ONE OF THEM NEEDS ANOTHER'S ANSWER. The
     profile and the FX table are a scoped read and a shared one; the employers
     and the grants are two more scoped ones. This function draws the whole
     Equity screen, so four sequential awaits is four round trips on Postgres for
     one page — and on SQLite the `Promise.all` costs nothing, because all four
     resolve already-computed values. `getProfile` in `src/lib/profile.ts` makes
     the same call about its own two reads and for the same reason.

     THE RATES ARE THE WHOLE TABLE RATHER THAN ONE DATE'S, and that is not a
     convenience: every figure here converts at ITS OWN date — the assumption's
     for a scenario, the liquidation's for money that arrived — and the vesting
     curve converts point by point. A grant priced by a 2026 round and one priced
     by a 2021 round land on different rates deliberately; see the block at the
     top of this file. */
  const [profile, rates, employers, allGrants] = await Promise.all([
    getProfile(scope),
    loadFxRates(scope),
    listEmployers(scope),
    listGrants(scope),
  ]);
  const baseCurrency = profile.currency || "EUR";
  const byEmployer = assumptions(employers);

  const allRows: ScenarioRow[] = allGrants.map((grant) => {
    const scenario = scenarioOf(grant, byEmployer.get(grant.employerId) ?? null, asOf);
    if (scenario.value === null) {
      return { grant, scenario, baseValue: null, baseIfYouStay: null };
    }
    /* A CANCELLED OR EXPIRED GRANT IS NOUGHT WITH NO ASSUMPTION BEHIND IT, which
       is the one way a Scenario can have a figure and no price — and the first
       version dereferenced the assumption's date to convert it, so opening the
       section with a cancelled grant on file threw. Nought converts to nought in
       every currency, so there is nothing to look up and no rate to be missing. */
    if (!scenario.assumption) {
      return { grant, scenario, baseValue: scenario.value, baseIfYouStay: scenario.ifYouStay };
    }
    // THE ASSUMPTION'S DATE, for both. See the block at the top of this file.
    const on = scenario.assumption.on;
    return {
      grant,
      scenario,
      baseValue: convert(scenario.value, scenario.currency, baseCurrency, on, rates),
      baseIfYouStay: convert(scenario.ifYouStay ?? 0, scenario.currency, baseCurrency, on, rates),
    };
  });

  /* ---------------------------------------------------------------------------
     THE PER-COMPANY CARDS ARE BUILT BEFORE THE FILTER, AND EVERYTHING ELSE AFTER.

     Scoping the page to one employer scopes the hero, the chart and the table —
     but not the row of cards, because the cards are how the reader got here and
     how they get back out. A filtered page whose card row contained only the
     company already selected would be a door that locks behind you.
  --------------------------------------------------------------------------- */
  const cards = employers
    .filter((e) => e.grants > 0)
    .map((e) => {
      const mine = allRows.filter((r) => r.grant.employerId === e.id);
      const pricedRows = mine.filter((r) => r.baseValue !== null);
      const reasons = new Set(
        mine.filter((r) => r.baseValue === null)
          .map((r) => r.scenario.withheld ?? `no rate for ${r.scenario.currency}`),
      );
      /* ON THE STATE, NOT ON THE FIGURE. `endedWithNothing` is true only for a
         grant that PRODUCED nothing, so a bought-out company was not counted as
         settled and its card read "€0" beside a six-figure settlement. */
      const settled = mine.length > 0 && mine.every((r) => hasEnded(r.grant.state));
      return {
        id: e.id,
        name: e.name,
        website: e.website,
        grants: mine.length,
        settled,
        total: pricedRows.length
          ? Math.round(pricedRows.reduce((n, r) => n + r.baseValue!, 0) * 100) / 100
          : null,
        /* ONE REASON OR NONE. Several grants withheld for different reasons is
           not a sentence a card has room for, and picking the first would name
           whichever happened to sort first — the table below carries each. */
        withheld: pricedRows.length ? null
          : reasons.size === 1 ? [...reasons][0]!
            : "several grants, for different reasons — see the table",
      };
    });

  /* FILTERED HERE, ONCE, AND EVERY AGGREGATE BELOW INHERITS IT. The alternative
     was recomputing each figure per employer in the view, which would have meant
     a second implementation of the total, the curve and the realised sum — three
     more places for the page to disagree with its own table. */
  const scoped = only != null;
  const grants = scoped ? allGrants.filter((g) => g.employerId === only) : allGrants;
  const rows = scoped ? allRows.filter((r) => r.grant.employerId === only) : allRows;
  const onlyName = scoped ? employers.find((e) => e.id === only)?.name ?? null : null;

  let total = 0, ifYouStay = 0, priced = 0, withheld = 0;
  const reasons = new Set<string>();
  const unconvertible: EquityPresentation["unconvertible"] = [];
  for (const r of rows) {
    if (r.scenario.value === null) {
      withheld += 1;
      reasons.add(r.scenario.withheld!);
      continue;
    }
    if (r.baseValue === null) {
      unconvertible.push({
        id: r.grant.id, employer: r.grant.employer,
        currency: r.scenario.currency, value: r.scenario.value,
      });
      /* A FIGURE THAT EXISTS AND CANNOT BE CONVERTED IS ITS OWN REASON, and not
         one of the row's — the Scenario computed fine. Named here so a hero with
         nothing to show can say "no rate" rather than blaming the inputs. */
      reasons.add(`no rate for ${r.scenario.currency} on the price's date`);
      continue;
    }
    total += r.baseValue;
    ifYouStay += r.baseIfYouStay ?? r.baseValue;
    priced += 1;
  }

  /* ---------------------------------------------------------------------------
     THE REALISED TOTAL, CONVERTED AT EACH PAYOUT'S OWN DATE.

     PER LIQUIDATION AND NOT PER GRANT. Two payouts from one grant three years
     apart are two different euros; converting them together at either date would
     smear three years of currency movement into what equity paid. That is the
     same non-negotiable the Scenario obeys, and here it is about MONEY THAT
     ARRIVED rather than a guess — so getting it wrong would corrupt the one
     figure in this section that is fully defensible.
  --------------------------------------------------------------------------- */
  /* ---------------------------------------------------------------------------
     ALL OF IT ON ONE AXIS.

     ONLY THE GRANTS THE TOTAL COUNTS. A grant with no price, or one whose
     currency has no rate, is missing from the headline figure — and drawing it
     into the chart anyway would end the curve somewhere the printed total does
     not, with nothing on screen to say which is right. The callouts that name
     those grants are what covers the gap, on both.

     CONVERTED POINT BY POINT AT THE ASSUMPTION'S DATE, the same rate and the same
     day as the row's own figure, so the last bar and the headline agree by
     construction rather than by coincidence.
  --------------------------------------------------------------------------- */
  const series: CurvePoint[][] = [];
  let drawnIfYouStay = 0;
  const curveExcluded: EquityPresentation["curveExcluded"] = [];
  const leaveOut = (r: ScenarioRow, why: string) =>
    curveExcluded.push({ id: r.grant.id, employer: r.grant.employer, why });

  for (const r of rows) {
    const a = r.scenario.assumption;
    if (r.scenario.value === null) { leaveOut(r, r.scenario.withheld!); continue; }
    if (r.baseValue === null || !a) {
      leaveOut(r, `no rate for ${r.scenario.currency} on the price's date`);
      continue;
    }
    const points = valueOverTime(r.grant, a, asOf);
    if (!points.length) { leaveOut(r, "no vesting schedule on file"); continue; }
    const inBase = points.map((p) => ({
      ...p, value: convert(p.value, r.scenario.currency, baseCurrency, a.on, rates),
    }));
    /* IF ANY POINT WILL NOT CONVERT, THE WHOLE GRANT STAYS OUT. Half a curve
       summed into the total is a dip nothing in the data explains. In practice
       one rate covers every point — they share a date — so this is all or none. */
    if (inBase.some((p) => p.value === null)) {
      leaveOut(r, `no rate for ${r.scenario.currency} on the price's date`);
      continue;
    }
    series.push(inBase as CurvePoint[]);
    drawnIfYouStay += r.baseIfYouStay ?? r.baseValue;
  }

  let realisedTotal = 0, realisedCount = 0, traced = 0, anyRealised = false;
  let owedTotal = 0, owedCount = 0, anyOwed = false;
  let withheldTotal = 0, anyWithheld = false;
  let owedNext: string | null = null;
  const realisedUnconvertible: EquityPresentation["realised"]["unconvertible"] = [];
  for (const grant of grants) {
    for (const l of grant.liquidations) {
      /* ---------------------------------------------------------------------
         MONEY THAT ARRIVED AND MONEY THAT IS OWED ARE COUNTED APART.

         One is in a bank account and the other is a promise with a date on it. A
         real acquisition settled 30% on signing and 70% eight months later, and a
         single "realised" figure covering both would tell the reader they have
         money they cannot spend. Adding a promise to a fact is the failure this
         whole section is shaped around; that it is a very likely promise does not
         make it a different kind of thing.
      --------------------------------------------------------------------- */
      if (!isPaid(l)) {
        owedCount += 1;
        /* CONVERTED AT THE DUE DATE, WHICH IS A FUTURE RATE NOBODY HAS. `convert`
           returns the latest rate on or before the date, so a due date in the
           future gets today's — the only honest available answer, and it is why
           the screen says an owed figure moves with the exchange rate. */
        /* THE GROSS, BECAUSE THAT IS ALL A FUTURE PAYOUT HAS. What will actually
           land is after tax and social security, and no rate for that exists
           anywhere in this app — khipu-private#46 rules out a tax figure at payout in as many
           words. So an owed figure is honestly gross, and the screen says so
           rather than quietly showing a number the reader will not receive. */
        const stated = l.gross ?? l.amount;
        const inBase = l.dueOn && stated !== null
          ? convert(stated, l.currency, baseCurrency, l.dueOn, rates) : null;
        if (inBase === null) continue;
        owedTotal += inBase;
        anyOwed = true;
        if (l.dueOn && (owedNext === null || l.dueOn < owedNext)) owedNext = l.dueOn;
        continue;
      }

      realisedCount += 1;
      if (l.transactionId != null) traced += 1;
      /* THE NET, BECAUSE THIS IS THE ONE FIGURE IN THE SECTION THAT IS A FACT.
         What arrived is what arrived; the gross is what the letter promised, and
         adding gross figures into a "what equity has paid" total would report
         money the tax office took as money the reader has. A row with no net yet
         has not arrived and is counted under `owed` above. */
      if (l.amount === null) continue;
      const inBase = convert(l.amount, l.currency, baseCurrency, l.receivedOn!, rates);
      if (inBase === null) {
        realisedUnconvertible.push({
          id: l.id, employer: grant.employer, currency: l.currency, amount: l.amount,
        });
        continue;
      }
      realisedTotal += inBase;
      anyRealised = true;

      if (l.gross !== null && l.gross > l.amount) {
        const gap = convert(l.gross - l.amount, l.currency, baseCurrency, l.receivedOn!, rates);
        if (gap !== null) { withheldTotal += gap; anyWithheld = true; }
      }
    }
  }

  return {
    baseCurrency, employers, grants, rows,
    candidates: await linkCandidates(scope),
    realised: {
      /* NULL WHEN NOTHING CONVERTED, so "nothing has been paid out" and "we could
         not convert what was" stay different answers. */
      total: anyRealised ? Math.round(realisedTotal * 100) / 100 : null,
      count: realisedCount,
      traced,
      unconvertible: realisedUnconvertible,
    },
    owed: {
      total: anyOwed ? Math.round(owedTotal * 100) / 100 : null,
      count: owedCount,
      nextOn: owedNext,
    },
    /* WHAT WAS WITHHELD, OBSERVED AND NEVER COMPUTED. Gross minus net, summed
       over payouts that have both. It is arithmetic on two figures the reader
       supplied, not a tax rate applied to anything — and it is reported apart
       from both so nobody mistakes it for one. Null when no payout carries both,
       because "nothing was withheld" and "we cannot tell" are different. */
    withheldTax: anyWithheld ? Math.round(withheldTotal * 100) / 100 : null,
    /* NULL RATHER THAN ZERO WHEN NOTHING PRICED, which is the distinction the
       whole section turns on: €0 says the equity is worthless, and null says
       nobody has yet said what it is worth. */
    /* ---------------------------------------------------------------------
       THE SAME ROWS, GROUPED BY COMPANY.

       BUILT FROM `rows` RATHER THAN RE-QUERIED, so a card can never disagree
       with the table underneath it — they are the same converted figures, added
       up a different way. The reason a company shows no figure is the reason its
       own rows withheld, not a guess made here from how many there were.
    --------------------------------------------------------------------- */
    byEmployer: cards,
    only: only ?? null, onlyName,
    curve: mergeCurves(series), curveExcluded,
    curveIfYouStay: series.length ? Math.round(drawnIfYouStay * 100) / 100 : null,
    total: priced ? Math.round(total * 100) / 100 : null,
    totalIfYouStay: priced ? Math.round(ifYouStay * 100) / 100 : null,
    priced, withheld, unconvertible,
    withheldReason: reasons.size === 1 ? [...reasons][0]! : null,
  };
}
