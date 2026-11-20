import type { GoalReading } from "./plan";

/* ---------------------------------------------------------------------------
   Reachable: a property of the WHOLE SET of Goals, never of one.

   THREE GOALS EACH AFFORDABLE ALONE CAN BE JOINTLY IMPOSSIBLE, which is the whole
   reason this is not a per-card verdict. Every Goal's Required funding looks fine
   beside the monthly surplus; the surplus is one pool, and it can only be spent
   once. So the Goals are served in an order against ONE pool, and each is judged
   on what is left when its turn comes.

   THE SURPLUS IS NOT DEFINED HERE. It arrives as `cash`, read by the caller from
   the app's single definition (the typical closed month of `lib/baseline`, via
   `computeCashPosition`). A second definition of a surplus is how a page and a
   finding come to disagree about the reader's own money.

   THE EMERGENCY FUND IS THE FIRST CALL ON IT. Capacity is not tolerance: someone
   with an aggressive appetite and no buffer is told to build the buffer first,
   and the Goal it displaces carries `behindEmergency` so the reason travels with
   the verdict. The call is the gap spread over `EMERGENCY_BUILD_MONTHS` — a
   default, not a law — because a buffer with no horizon would swallow the whole
   surplus for as long as it took and every Goal would read "unreachable".

   REQUIRED FUNDING IS MEASURED AGAINST THE GOAL'S PLACE IN THE SURPLUS ALONE, and
   Pace is NEVER added to it. This was first written the other way, on the
   argument that a standing transfer into a Funding source is `invest`, inside
   Committed, and so already subtracted from the surplus. The rollup says
   otherwise: `monthly-income.sql` counts EVERY non-internal positive credit on a
   non-credit account as income, and both it and `monthly-spend.sql` drop
   `is_internal = 1` rows. So however money reaches a Funding source it is already
   inside the surplus:
     (a) salary paid straight into savings is income;
     (b) an internal transfer is excluded from income AND spend, so it was never
         subtracted;
     (c) an unflagged transfer has its debit counted as `invest` spend and its
         credit counted as income, and the two cancel.
   Adding standing Pace on top would count that money twice, and across competing
   Goals it would let every one of them claim it. Pace stays a displayed figure,
   intention beside behaviour, and never capacity.

   "THE EXISTING FUNDING OF THAT GOAL" is its PROGRESS BALANCE, which is already
   netted inside Required funding (`target - progress`, spread over the months
   left). It is not a monthly flow and is not added here.

   ORDER: earliest target date first, then by id so the answer is stable. A Goal
   with no date has no Required funding and is not allocated. A Goal that cannot
   be met does NOT drain the pool — starving every later Goal for one that was
   going to fail anyway would report a cascade that is not there.

   WHAT BREAKS FIRST is the first Goal in that order that does not fit, named by
   id. A message cannot be matched against a card; an id can.

   NO FIGURE IN A SENTENCE. Reasons here carry no amounts, so the view can print
   every one with its currency and in the reader's format.
--------------------------------------------------------------------------- */

/** Months over which an emergency-fund gap is asked of the surplus. A default. */
export const EMERGENCY_BUILD_MONTHS = 12;

/** Share of Required funding that must be coverable for a Goal to be at risk and not unreachable. */
export const AT_RISK_COVERAGE = 0.5;

/** Sub-cent residue is not a shortfall. */
const EPS = 0.005;

/** What the caller knows about cash, in the reporting currency. */
export type CashContext =
  | {
      /** The monthly surplus: income less Committed and discretionary spend. May be negative. */
      surplus: number;
      /** The buffer: a target in money and what is held against it, or why neither is known. */
      emergency: { target: number; liquid: number } | { withheld: string };
    }
  | { withheld: string };

export type EmergencyCall =
  | {
      /** Target less what is held, never negative. */
      gap: number;
      /** What closing the gap over the build horizon asks each month. */
      perMonth: number;
      /** What it actually takes from the surplus, which cannot exceed the surplus. */
      taken: number;
    }
  | { withheld: string };

export type Reach =
  | {
      status: "reachable" | "at-risk" | "unreachable";
      /** Required funding, per month. */
      needed: number;
      /** What this Goal could draw: what is left of the surplus when its turn comes. */
      available: number;
      /** `needed` less `available`; 0 when reachable. */
      shortfall: number;
      /** Reachable against the whole surplus alone, ignoring the other Goals. */
      individually: boolean;
      /** It would fit but for the emergency fund's call. */
      behindEmergency: boolean;
      /** Reachable only by taking everything left: the later Goals it leaves nothing for. */
      consumesAll: Array<{ id: string; name: string; needed: number }> | null;
    }
  | { withheld: string };

export type SetReach =
  | {
      surplus: number;
      emergency: EmergencyCall;
      /** Goal ids in the order they were served. */
      order: string[];
      /** What remains of the surplus after every Goal that fit. */
      left: number;
      /** The first Goal, in order, that does not fit; null when all do. */
      breaksFirst: string | null;
      /** Each Goal alone fits, the set does not. */
      jointlyImpossible: boolean;
    }
  | { withheld: string };

export const NO_CASH_READ = "the monthly surplus was not read for this view";

/** Attach a `Reach` to every reading and say what the set comes to. */
export function allocate<T extends Omit<GoalReading, "reach">>(
  goals: T[], cash: CashContext | undefined,
): { goals: Array<T & { reach: Reach }>; set: SetReach } {
  if (cash === undefined || "withheld" in cash) {
    const withheld = cash === undefined ? NO_CASH_READ : cash.withheld;
    return { goals: goals.map((g) => ({ ...g, reach: { withheld } })), set: { withheld } };
  }

  const emergency = callOf(cash);
  const taken = "taken" in emergency ? emergency.taken : 0;
  const pool0 = Math.max(0, cash.surplus - taken);

  type Demand = { g: T; needed: number };
  const demands: Demand[] = [];
  const reaches = new Map<string, Reach>();
  for (const g of goals) {
    if (!("perMonth" in g.funding)) { reaches.set(g.id, { withheld: g.funding.withheld }); continue; }
    demands.push({ g, needed: g.funding.perMonth });
  }
  demands.sort((a, b) =>
    (a.g.targetDate ?? "").localeCompare(b.g.targetDate ?? "") || a.g.id.localeCompare(b.g.id));

  let pool = pool0;
  let breaksFirst: string | null = null;
  let allIndividual = true;
  demands.forEach((d, i) => {
    const individually = d.needed <= pool0 + EPS;
    if (!individually) allIndividual = false;
    const available = pool;
    const fits = d.needed <= available + EPS;
    const shortfall = fits ? 0 : d.needed - available;
    const status = fits ? "reachable"
      : available / d.needed >= AT_RISK_COVERAGE ? "at-risk" : "unreachable";
    if (!fits && breaksFirst === null) breaksFirst = d.g.id;

    /* WHAT IT COSTS THE OTHERS, said only when it is true: this Goal fits, but
       only by taking the last of the pool, and a later Goal needed some of it. */
    const takesAll = fits && d.needed > EPS && pool - d.needed <= EPS;
    const costs = takesAll
      ? demands.slice(i + 1).filter((o) => o.needed > EPS)
          .map((o) => ({ id: o.g.id, name: o.g.name, needed: o.needed }))
      : [];

    reaches.set(d.g.id, {
      status, needed: d.needed, available, shortfall, individually,
      /* Would it have fit had the emergency fund asked for nothing? */
      behindEmergency: !fits && taken > EPS && d.needed <= available + taken + EPS,
      consumesAll: costs.length ? costs : null,
    });
    if (fits) pool -= d.needed;
  });

  return {
    goals: goals.map((g) => ({ ...g, reach: reaches.get(g.id)! })),
    set: {
      surplus: cash.surplus, emergency, order: demands.map((d) => d.g.id), left: pool,
      breaksFirst, jointlyImpossible: breaksFirst !== null && allIndividual,
    },
  };
}

function callOf(cash: Extract<CashContext, { surplus: number }>): EmergencyCall {
  if ("withheld" in cash.emergency) return { withheld: cash.emergency.withheld };
  const gap = Math.max(0, cash.emergency.target - cash.emergency.liquid);
  const perMonth = gap / EMERGENCY_BUILD_MONTHS;
  return { gap, perMonth, taken: Math.min(perMonth, Math.max(0, cash.surplus)) };
}
