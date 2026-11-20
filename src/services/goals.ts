/* ---------------------------------------------------------------------------
   GOALS, AS A SERVICE (khipu-private#252). `app/goals/actions.ts`, the Goals page and the API
   reach the same Operations, so a reading of a Goal's progress cannot differ
   between the screen and an agent.

   `getGoals` RETURNS THE DOMAIN, NOT THE WIRE, as `getNetWorth` does: the plan
   (`planGoals`, pure), the reporting currency and the accounts a Goal may be
   funded by. Whether progress is KNOWN or WITHHELD is `planGoals`' decision —
   a Goal with no Funding source has no progress rather than a progress of zero
   (GLOSSARY § What is being saved toward) — and the API handler only renders it.

   THE REFUSALS ARE `lib/goals/records`' AND ARE SENTENCES FOR THE READER. They
   come back as `{ ok: false, message }` there; here they are `OperationRefused`,
   which rolls the write back and answers `422`. "Not found, or not yours" is a
   plain Error from `requireOwned`; it becomes `OperationNotFound` so an id that
   belongs to somebody else answers 404, indistinguishable from one that never
   existed.

   AN UPDATE IS A MERGE. The page sends the whole draft; the API sends a merge
   patch. Both reach `updateGoal` with the fields they mean to change, and the
   rest are read from the stored Goal, so a client that names only the target
   cannot silently clear the Funding source — the failure `saveGoal`'s header
   describes for the draft's `note`.

   PERMISSIONS. `khipu.goals.read` and `khipu.goals.write`. Reading a Goal's
   progress also reveals the balances of its Funding source, which is the cost of
   a Goal being "an amount, a date and the accounts that fund it"; the resource
   Permission is still the right unit (ADR-0010).
--------------------------------------------------------------------------- */
import {
  fundableAccounts, goalsFrom,
  type Projection, type ProjectionAssumptions, type Provision, type Shortfall, type ShortfallAssumptions,
  type StateIncome,
} from "@/lib/goals";
import { getProfile } from "@/lib/profile";
import {
  deleteStateProvision as removeStateProvisionRow, saveStateProvision, type StateProvisionDraft,
} from "@/lib/goals/state-provision-records";
import { financeDataFor, goalsPlanFor, retirementReadingFor } from "@/lib/goals/read";
import { computeCashPosition } from "@/lib/signals";
import { PENSION_ACCOUNT_KINDS } from "@/lib/selectors";
import {
  deletePension as removePensionRow, savePension, type PensionDraft,
} from "@/lib/goals/pension-records";
import { today } from "@/lib/subscriptions/cadence";
import { deleteGoal as removeGoalRow, saveGoal, type GoalDraft } from "@/lib/goals/records";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

export type GoalsData = {
  plan: ReturnType<typeof goalsFrom>;
  /** The reporting currency every Goal's target and progress is in. */
  currency: string;
  fundable: ReturnType<typeof fundableAccounts>;
};

/** Every Goal with its progress, and the accounts that could fund one. */
export const getGoals = defineOperation({
  name: "getGoals",
  permission: "khipu.goals.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<GoalsData> => {
    /* THE SURPLUS AND THE BUFFER ARE THE APP'S OWN, read through the cash
       position the emergency-fund signal reads, so Reachable cannot disagree
       with it. The plan is read once per request in `lib/goals/read`, which the
       overview's findings share. */
    const { data, currency, plan } = await goalsPlanFor(ctx.scope, await computeCashPosition(ctx.scope));
    return { plan, currency, fundable: fundableAccounts(data) };
  },
});

/* ---------------------------------------------------------------------------
   THE RETIREMENT READING (khipu-private#60). It is the Goals section's second reading and
   shares its Permissions: a pension is provision for a goal with a long date,
   and a token that may read Goals may read what it is provisioned from.

   PROVISION TODAY, STATE INCOME, THE PROJECTED POT AND THE SHORTFALL, side by
   side and never summed. Provision today is already inside net worth
   (`netWorth` counts it under pensions); the pot and the shortfall are
   conditional, at the reader's own defaults, and carry the assumptions that
   produced them. The page re-runs both in the browser when the reader tries
   other inputs; the API (khipu-private#284) states them at the defaults, as returned here.
--------------------------------------------------------------------------- */
export type RetirementData = {
  provision: Provision;
  /** State provision: income arriving, read from its own store and never from the read model. */
  stateIncome: StateIncome;
  /** The reporting currency every provision figure is in. */
  currency: string;
  /**
   * THE PROJECTED POT AT THE READER'S OWN DEFAULTS (khipu-private#65), conditional and never
   * stored. It carries its assumptions; the view re-runs `projectPot` over
   * `provision.items` when the reader tries others, so none of this needs the FX
   * table in the browser.
   */
  projection: Projection;
  /** The preference defaults the projection started from, for the inputs to start at. */
  assumptions: ProjectionAssumptions;
  /** The target income and withdrawal rate the shortfall started from. */
  shortfallAssumptions: ShortfallAssumptions;
  /**
   * THE SHORTFALL AT THOSE DEFAULTS (khipu-private#66), over `projection`, so the two cannot
   * disagree. The page recomputes it beside its own inputs; the API reads it here.
   */
  shortfall: Shortfall;
  /**
   * Funded pensions whose balance Khipu summed from their transactions rather than
   * read from the institution (`lib/balances.ts`). Every figure resting on one is
   * DERIVED on the wire, as net worth's pensions bucket already says for the same
   * accounts; `Provision` carries no provenance, so it is read here beside it.
   */
  derived: Array<{ id: string; name: string }>;
  /** `YYYY-MM-DD`: the day the projection was made, passed to the pure function. */
  today: string;
};

/** Every pension, Funded and Reported, with what each is worth today. */
export const getRetirement = defineOperation({
  name: "getRetirement",
  permission: "khipu.goals.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<RetirementData> => {
    const data = await financeDataFor(ctx.scope);
    const currency = data.meta.currency ?? "EUR";
    const { preferences } = await getProfile(ctx.scope);
    const day = today();
    /* DEFAULTS FROM THE READER'S PREFERENCES, which are edited in the profile form on
       Settings; the Retirement panel changes them for one visit only. The read is
       `lib/goals/retirement`'s, shared with the Goal ladder (khipu-private#294). */
    const r = await retirementReadingFor(ctx.scope, data, preferences, day);
    return {
      provision: r.provision, stateIncome: r.stateIncome, projection: r.projection,
      assumptions: r.assumptions, shortfallAssumptions: r.shortfallAssumptions, shortfall: r.shortfall,
      derived: data.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind) && a.balanceSource === "derived")
        .map((a) => ({ id: a.id, name: a.name })),
      today: day, currency,
    };
  },
});

const NOT_YOURS = /^Not found, or not yours/;

/** `lib/goals/records` reports a refusal as a value and an unowned id as a thrown Error. */
async function written(call: () => ReturnType<typeof saveGoal>): Promise<{ id: string; name: string }> {
  let r;
  try { r = await call(); } catch (e) {
    if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such goal.");
    throw e;
  }
  if (!r.ok) throw new OperationRefused(r.message);
  return { id: r.id, name: r.name };
}

export type GoalInput = GoalDraft;

/** Add a Goal. An empty Funding source is legitimate: the Goal then withholds its progress. */
export const createGoal = defineOperation<GoalInput, { id: string; name: string }>({
  name: "createGoal",
  permission: "khipu.goals.write",
  kind: "write",
  target: (_in, out) => `goal:${out.id}`,
  run: async (ctx, input) => written(() => saveGoal(ctx.scope, null, input)),
});

export type GoalChange = {
  name?: string;
  target?: number;
  /** `null` clears the date, absent leaves it. */
  targetDate?: string | null;
  fundedBy?: string[];
};

/** Change a Goal. Fields left out are kept as stored, the Funding source included. */
export const updateGoal = defineOperation<{ id: string; change: GoalChange }, { id: string; name: string }>({
  name: "updateGoal",
  permission: "khipu.goals.write",
  kind: "write",
  target: (i) => `goal:${i.id}`,
  run: async (ctx, { id, change }) => {
    const stored = await ctx.scope.store.goals.find(id);
    if (!stored) throw new OperationNotFound("No such goal.");
    const links = await ctx.scope.store.goals.funding();
    const draft: GoalDraft = {
      name: change.name ?? stored.name,
      target: change.target ?? stored.target,
      targetDate: change.targetDate === undefined ? stored.targetDate : change.targetDate,
      fundedBy: change.fundedBy ?? links.filter((l) => l.goalId === id).map((l) => l.accountId),
    };
    return written(() => saveGoal(ctx.scope, id, draft));
  },
});

/** Remove a Goal. Its Funding links go with it; the accounts and their transactions are untouched. */
export const deleteGoal = defineOperation<{ id: string }, { id: string; name: string }>({
  name: "deleteGoal",
  permission: "khipu.goals.write",
  kind: "write",
  target: (i) => `goal:${i.id}`,
  run: async (ctx, { id }) => {
    try {
      const { name } = await removeGoalRow(ctx.scope, id);
      return { id, name };
    } catch (e) {
      if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such goal.");
      throw e;
    }
  },
});

/* A Reported pension is written the way a Goal is: `lib/goals/pension-records`
   reports a refusal as a value and an unowned id as a thrown Error, and both
   become what the API's status codes expect. */
async function writtenPension(
  call: () => ReturnType<typeof savePension>,
): Promise<{ id: string; name: string }> {
  let r;
  try { r = await call(); } catch (e) {
    if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such pension.");
    throw e;
  }
  if (!r.ok) throw new OperationRefused(r.message);
  return { id: r.id, name: r.name };
}

export type PensionInput = PensionDraft;

/** Record a Reported pension: the provider's value and the date they gave it. */
export const createPension = defineOperation<PensionInput, { id: string; name: string }>({
  name: "createPension",
  permission: "khipu.goals.write",
  kind: "write",
  target: (_in, out) => `pension:${out.id}`,
  run: async (ctx, input) => writtenPension(() => savePension(ctx.scope, null, input)),
});

export type PensionChange = Partial<PensionDraft>;

/** Change a Reported pension. Fields left out are kept as stored. */
export const updatePension = defineOperation<{ id: string; change: PensionChange }, { id: string; name: string }>({
  name: "updatePension",
  permission: "khipu.goals.write",
  kind: "write",
  target: (i) => `pension:${i.id}`,
  run: async (ctx, { id, change }) => {
    const stored = await ctx.scope.store.pensions.find(id);
    if (!stored) throw new OperationNotFound("No such pension.");
    return writtenPension(() => savePension(ctx.scope, id, {
      name: change.name ?? stored.name,
      kind: change.kind === undefined ? stored.kind : change.kind,
      currentValue: change.currentValue ?? stored.currentValue,
      /* A ROW THAT NEVER HAD A DATE CANNOT BE EDITED WITHOUT ONE, which is the
         point: saving a figure under no date is how a stale statement comes to
         read as today's. The validation says so in a sentence. */
      valueDate: change.valueDate ?? stored.valueDate ?? "",
    }));
  },
});

/** Remove a Reported pension. Nothing else references one. */
export const deletePension = defineOperation<{ id: string }, { id: string; name: string }>({
  name: "deletePension",
  permission: "khipu.goals.write",
  kind: "write",
  target: (i) => `pension:${i.id}`,
  run: async (ctx, { id }) => {
    try {
      const { name } = await removePensionRow(ctx.scope, id);
      return { id, name };
    } catch (e) {
      if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such pension.");
      throw e;
    }
  },
});

/* ---------------------------------------------------------------------------
   STATE PROVISION (khipu-private#63): recorded, edited and removed as income from a date.
   Shares the Goals Permissions, as pensions do. It is read by `getRetirement`
   alone, from a store of its own — see `domain/state-provisions.ts` for why
   nothing here can reach net worth.
--------------------------------------------------------------------------- */
async function writtenStateProvision(
  call: () => ReturnType<typeof saveStateProvision>,
): Promise<{ id: string; name: string }> {
  let r;
  try { r = await call(); } catch (e) {
    if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such state provision.");
    throw e;
  }
  if (!r.ok) throw new OperationRefused(r.message);
  return { id: r.id, name: r.name };
}

export type StateProvisionInput = StateProvisionDraft;

/** Record income the state will pay from a date. There is no value to give, and none is kept. */
export const createStateProvision = defineOperation<StateProvisionInput, { id: string; name: string }>({
  name: "createStateProvision",
  permission: "khipu.goals.write",
  kind: "write",
  target: (_in, out) => `state-provision:${out.id}`,
  run: async (ctx, input) => writtenStateProvision(() => saveStateProvision(ctx.scope, null, input)),
});

export type StateProvisionChange = Partial<StateProvisionDraft>;

/** Change State provision. Fields left out are kept as stored. */
export const updateStateProvision = defineOperation<
  { id: string; change: StateProvisionChange }, { id: string; name: string }
>({
  name: "updateStateProvision",
  permission: "khipu.goals.write",
  kind: "write",
  target: (i) => `state-provision:${i.id}`,
  run: async (ctx, { id, change }) => {
    const stored = await ctx.scope.store.stateProvisions.find(id);
    if (!stored) throw new OperationNotFound("No such state provision.");
    return writtenStateProvision(() => saveStateProvision(ctx.scope, id, {
      name: change.name ?? stored.name,
      amount: change.amount ?? stored.amount,
      period: change.period ?? (stored.period as StateProvisionDraft["period"]),
      startsOn: change.startsOn ?? stored.startsOn,
      currency: change.currency ?? stored.currency,
    }));
  },
});

/** Remove State provision. Nothing else references one. */
export const deleteStateProvision = defineOperation<{ id: string }, { id: string; name: string }>({
  name: "deleteStateProvision",
  permission: "khipu.goals.write",
  kind: "write",
  target: (i) => `state-provision:${i.id}`,
  run: async (ctx, { id }) => {
    try {
      const { name } = await removeStateProvisionRow(ctx.scope, id);
      return { id, name };
    } catch (e) {
      if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such state provision.");
      throw e;
    }
  },
});
