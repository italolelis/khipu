/* ---------------------------------------------------------------------------
   EMPLOYER EQUITY, AS A SERVICE (khipu-private#256). Employers, Grants, Tranches, share
   prices, liquidations and the financing-news watch, plus the one slow thing
   that sits beside them: checking financing news. `app/equity/actions.ts`, both equity pages
   and the API all reach this file; `import-graph.test.ts` fails if they reach
   past it.

   WHAT MOVED HERE IS THE BODY OF `app/equity/actions.ts`, UNCHANGED IN
   BEHAVIOUR. The write functions in `lib/equity-records.ts` throw with prose a
   reader sees ("A grant needs a positive number of units."), and `refusing()`
   turns those into `OperationRefused` so the wrapper rolls the write back and
   writes no audit row, and the action hands the same sentence to the form. A
   "No such grant." is `OperationNotFound` instead, so touching somebody else's
   row reads like touching one that does not exist (404, never 403).

   THE JOB, AND WHY IT IS ONE. `requestNewsCheck` names a company to a model AND
   its search backend: tens of seconds, and a client that timed out and retried
   would bill the owner twice. It refuses BEFORE a job is claimed when it cannot
   run (no key, the company is not watched), so a refusal costs no job row and no
   call.

   NO PLAN DOCUMENTS. A plan document's text used to be read here and sent to a
   model to prefill a Grant's terms. It was removed: a Grant is three numbers and
   a date, and typing them was never the hard part.

   PERMISSIONS. Everything here is `khipu.equity.read|write`. The news check
   ALSO needs `khipu.ai.write` (it spends the owner's money and sends a name to a
   third party), and following any job needs `khipu.jobs.read`.
--------------------------------------------------------------------------- */
import { vestingOf, type AssumptionInput, type Vesting } from "@/lib/equity";
import {
  addLiquidation as addLiquidationRecord, addTranche as addTrancheRecord, clearNews,
  createEmployer as createEmployerRecord, createGrant as createGrantRecord,
  deleteEmployer as deleteEmployerRecord, deleteGrant as deleteGrantRecord,
  deleteLiquidation as deleteLiquidationRecord, deleteTranche as deleteTrancheRecord,
  employerRemoval, listEmployers, listGrants, listTranches,
  updateEmployer as updateEmployerRecord, updateGrant as updateGrantRecord,
  type EmployerInput, type EmployerRow, type GrantInput, type LiquidationInput,
} from "@/lib/equity-records";
import { equityPresentation, type EquityPresentation, type ScenarioRow } from "@/lib/equity-present";
import { AI_PROVIDER, NEWS_DISCLOSURE } from "@/lib/equity-news";
import { checkFinancingNews } from "@/lib/ai/financing-news";
import { amountOf } from "@/lib/money/parse";
import { getProfile } from "@/lib/profile";
import { getCredentials, hasCredentials } from "@/lib/sources/credentials";
import { today } from "@/lib/subscriptions/cadence";
import type { Scope } from "@/lib/scope";
import { assertAiEnabled } from "./ai-switch";
import { guarded } from "./ai";
import { defineJobOperation } from "./jobs";
import {
  defineOperation, OperationNotFound, OperationRefused, type Ctx, type Permission,
} from "./operation";

export type { EmployerInput, GrantInput, LiquidationInput };

export const EQUITY_JOB_KINDS = {
  news: "equity-news",
} as const;

/**
 * A form's raw text as a number, or NaN when it cannot be read.
 *
 * PARSED HERE RATHER THAN IN THE DIALOG OR THE ACTION, so every count goes
 * through the same refusal: `amountOf` returns null on anything it cannot read,
 * and NaN is what makes the model say so instead of an adapter inventing a
 * zero-unit tranche on a real date.
 */
export const formAmount = (raw: string): number => amountOf(raw) ?? Number.NaN;

/* ------------------------------- the helpers ------------------------------- */

/**
 * Run a record function, and say its failures as the Service does. Prose from
 * the records is a refusal; "No such …" is a row that is not the caller's.
 */
async function refusing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof OperationRefused || e instanceof OperationNotFound) throw e;
    if (e instanceof Error && /^No such /.test(e.message)) throw new OperationNotFound(e.message);
    if (e instanceof Error) throw new OperationRefused(e.message);
    throw e;
  }
}

async function employerOf(scope: Scope, id: number): Promise<EmployerRow> {
  const found = (await listEmployers(scope)).find((e) => e.id === id);
  if (!found) throw new OperationNotFound("No such employer.");
  return found;
}

export type GrantView = {
  row: ScenarioRow;
  vesting: Vesting;
};

const viewOf = (row: ScenarioRow, asOf: string): GrantView => ({ row, vesting: vestingOf(row.grant, asOf) });

const sameGrant = (id: number) => (r: ScenarioRow) => r.grant.id === id;

/** A grant with its Scenario and schedule, read through the caller's own (possibly transactional) scope. */
async function grantViewOf(ctx: Ctx, id: number): Promise<GrantView & { baseCurrency: string; asOf: string }> {
  const asOf = today();
  const p = await equityPresentation(ctx.scope, asOf);
  const row = p.rows.find(sameGrant(id));
  if (!row) throw new OperationNotFound("No such grant.");
  return { ...viewOf(row, asOf), baseCurrency: p.baseCurrency, asOf };
}

/** The key, or a sentence a reader can act on. */
async function apiKeyOf(scope: Scope): Promise<string> {
  await assertAiEnabled(scope); // the master switch, before the key is even read (ai-switch.ts)
  let creds;
  try { creds = await getCredentials(scope, "openrouter"); } catch (e) {
    throw new OperationRefused(e instanceof Error ? e.message : "OpenRouter's key cannot be read.");
  }
  if (!creds?.apiKey) throw new OperationRefused(`No ${AI_PROVIDER} key is configured. Add one in Settings.`);
  return creds.apiKey;
}

/* --------------------------------- the reads ------------------------------- */

export type EquityPageData = EquityPresentation & {
  asOf: string;
};

/**
 * Everything the Equity screen shows. `employerId` scopes it to one company, and
 * an id that is not the reader's shows the whole page rather than an empty one.
 */
export const getEquityOverview = defineOperation({
  name: "getEquityOverview",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { employerId?: number | null }): Promise<EquityPageData> => {
    /* TODAY IS RESOLVED ONCE, HERE: `lib/equity` is pure and takes the day as an
       argument, because a cliff is a boundary and a function reading its own
       clock cannot be tested at one. */
    const asOf = today();
    const presentation = await equityPresentation(ctx.scope, asOf, input.employerId ?? null);
    return { ...presentation, asOf };
  },
});

export type GrantPageData = {
  row: ScenarioRow;
  employer: EmployerRow;
  baseCurrency: string;
  asOf: string;
  employers: EmployerRow[];
  candidates: EquityPresentation["candidates"];
  aiConnected: boolean;
  priceAgeDays: number;
};

/** One grant's page. Somebody else's id is "No such grant.", the same as one that never existed. */
export const getGrantPage = defineOperation({
  name: "getGrantPage",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<GrantPageData> => {
    const asOf = today();
    const p = await equityPresentation(ctx.scope, asOf);
    const row = p.rows.find(sameGrant(input.id));
    const employer = row && p.employers.find((e) => e.id === row.grant.employerId);
    if (!row || !employer) throw new OperationNotFound("No such grant.");
    const { preferences } = await getProfile(ctx.scope);
    return {
      row, employer, baseCurrency: p.baseCurrency, asOf, employers: p.employers,
      candidates: p.candidates,
      aiConnected: await hasCredentials(ctx.scope, "openrouter"),
      /* A DEFAULT, NOT A LAW: how long a private company's price may age before
         the screen says so is the reader's judgement. */
      priceAgeDays: preferences.equityPriceAgeDays,
    };
  },
});

export const getEmployers = defineOperation({
  name: "getEmployers",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<EmployerRow[]> => listEmployers(ctx.scope),
});

export const getEmployer = defineOperation({
  name: "getEmployer",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<EmployerRow> => employerOf(ctx.scope, input.id),
});

export type GrantList = { baseCurrency: string; asOf: string; grants: GrantView[] };


/** Every grant with its Scenario, optionally under one employer. */
export const getEquityGrants = defineOperation({
  name: "getEquityGrants",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { employerId?: number }): Promise<GrantList> => {
    const asOf = today();
    const p = await equityPresentation(ctx.scope, asOf);
    const rows = input.employerId === undefined
      ? p.rows : p.rows.filter((r) => r.grant.employerId === input.employerId);
    return { baseCurrency: p.baseCurrency, asOf, grants: rows.map((r) => viewOf(r, asOf)) };
  },
});

export const getEquityGrant = defineOperation({
  name: "getEquityGrant",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<GrantView & { baseCurrency: string; asOf: string }> => {
    return grantViewOf(ctx, input.id);
  },
});

export type EquitySummary = Pick<
  EquityPresentation,
  "baseCurrency" | "total" | "totalIfYouStay" | "priced" | "withheld" | "withheldReason"
  | "realised" | "owed" | "withheldTax" | "unconvertible"
> & { asOf: string; employerId: number | null };

/** The section's figures, scoped to one employer when asked. */
export const getEquitySummary = defineOperation({
  name: "getEquitySummary",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { employerId?: number }): Promise<EquitySummary> => {
    const asOf = today();
    if (input.employerId !== undefined) await employerOf(ctx.scope, input.employerId);
    const p = await equityPresentation(ctx.scope, asOf, input.employerId ?? null);
    return {
      asOf, employerId: input.employerId ?? null, baseCurrency: p.baseCurrency,
      total: p.total, totalIfYouStay: p.totalIfYouStay, priced: p.priced, withheld: p.withheld,
      withheldReason: p.withheldReason, realised: p.realised, owed: p.owed,
      withheldTax: p.withheldTax, unconvertible: p.unconvertible,
    };
  },
});

export const getTranches = defineOperation({
  name: "getTranches",
  permission: "khipu.equity.read",
  kind: "read",
  run: async (ctx: Ctx, input: { grantId: number }) =>
    refusing(() => listTranches(ctx.scope, input.grantId)),
});

/* ------------------------------ employer writes ---------------------------- */

export const createEmployer = defineOperation({
  name: "createEmployer",
  permission: "khipu.equity.write",
  kind: "write",
  target: (_i: EmployerInput, out: { id: number }) => `employer:${out.id}`,
  run: async (ctx: Ctx, input: EmployerInput) => {
    const id = await refusing(() => createEmployerRecord(ctx.scope, input));
    return { id, message: `${input.name.trim()} added.`, employer: await employerOf(ctx.scope, id) };
  },
});

export const updateEmployer = defineOperation({
  name: "updateEmployer",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { id: number; patch: Partial<EmployerInput> }) => `employer:${i.id}`,
  changed: (out: { changed: boolean }) => out.changed,
  run: async (ctx: Ctx, input: { id: number; patch: Partial<EmployerInput> }) => {
    await refusing(() => updateEmployerRecord(ctx.scope, input.id, input.patch));
    const employer = await employerOf(ctx.scope, input.id);
    return {
      changed: Object.keys(input.patch).length > 0, id: input.id, employer,
      message: `${employer.name} saved.`,
    };
  },
});

/** What deleting would take, so a dry run is the confirmation sentence. */
export const deleteEmployer = defineOperation({
  name: "deleteEmployer",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { id: number }) => `employer:${i.id}`,
  run: async (ctx: Ctx, input: { id: number }) => {
    const { name, grants } = await refusing(() => employerRemoval(ctx.scope, input.id));
    await refusing(() => deleteEmployerRecord(ctx.scope, input.id));
    return {
      name, grants,
      message: grants
        ? `${name} removed, with ${grants} ${grants === 1 ? "grant" : "grants"}.`
        : `${name} removed.`,
    };
  },
});

/**
 * Put a price on file for an employer, or take one off (`null`).
 *
 * `null` CLEARS IT, and that path matters: every Scenario figure rests on it, so
 * a reader who no longer stands behind a price must be able to remove it and get
 * the withheld hero back rather than a number they do not believe.
 */
export const setEmployerPrice = defineOperation({
  name: "setEmployerPrice",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { employerId: number; price: AssumptionInput | null }) => `employer:${i.employerId}`,
  run: async (ctx: Ctx, input: { employerId: number; price: AssumptionInput | null }) => {
    await refusing(() => updateEmployerRecord(ctx.scope, input.employerId, { price: input.price }));
    return {
      employer: await employerOf(ctx.scope, input.employerId),
      message: input.price
        ? "Price on file. Every figure it produces is printed with its date."
        : "Price removed. Scenario figures are withheld again.",
    };
  },
});

/** The employer's own consent switch for financing news. Off forgets what a check found. */
export const setNewsWatch = defineOperation({
  name: "setNewsWatch",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { id: number; on: boolean }) => `employer:${i.id}`,
  run: async (ctx: Ctx, input: { id: number; on: boolean }) => {
    await refusing(async () => {
      await updateEmployerRecord(ctx.scope, input.id, { watchNews: input.on });
      if (!input.on) await clearNews(ctx.scope, input.id);
    });
    return {
      employer: await employerOf(ctx.scope, input.id),
      message: input.on
        ? "Financing checks are on for this company. Nothing has been sent yet."
        : "Off, and anything a check had found has been forgotten.",
    };
  },
});

/* -------------------------------- grant writes ----------------------------- */

export const createGrant = defineOperation({
  name: "createGrant",
  permission: "khipu.equity.write",
  kind: "write",
  target: (_i: GrantInput, out: { id: number }) => `grant:${out.id}`,
  run: async (ctx: Ctx, input: GrantInput) => {
    const id = await refusing(() => createGrantRecord(ctx.scope, input));
    return { id, message: "Grant recorded.", ...(await grantViewOf(ctx, id)) };
  },
});

export const updateGrant = defineOperation({
  name: "updateGrant",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { id: number; patch: Partial<GrantInput> }) => `grant:${i.id}`,
  changed: (out: { changed: boolean }) => out.changed,
  run: async (ctx: Ctx, input: { id: number; patch: Partial<GrantInput> }) => {
    await refusing(() => updateGrantRecord(ctx.scope, input.id, input.patch));
    return {
      changed: Object.keys(input.patch).length > 0, id: input.id, message: "Grant saved.",
      ...(await grantViewOf(ctx, input.id)),
    };
  },
});

export const deleteGrant = defineOperation({
  name: "deleteGrant",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { id: number }) => `grant:${i.id}`,
  run: async (ctx: Ctx, input: { id: number }) => {
    await refusing(() => deleteGrantRecord(ctx.scope, input.id));
    return { message: "Grant removed. No other figure in Khipu changes." };
  },
});

/* ------------------------------ tranche writes ----------------------------- */

export const addTranche = defineOperation({
  name: "addTranche",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { grantId: number; vestsOn: string; units: number }) => `grant:${i.grantId}`,
  run: async (ctx: Ctx, input: { grantId: number; vestsOn: string; units: number }) => {
    const id = await refusing(() => addTrancheRecord(ctx.scope, input));
    return { id, vestsOn: input.vestsOn, units: input.units, message: "Tranche added." };
  },
});

/**
 * Remove a Tranche by the date it vests on, BY DATE RATHER THAN BY ID: the read
 * model the screens hold is the pure `Tranche`, a date and a count. Resolved
 * against this reader's own rows, so the date is a filter rather than a handle.
 */
export const removeTranche = defineOperation({
  name: "removeTranche",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { grantId: number; vestsOn: string }) => `grant:${i.grantId}`,
  run: async (ctx: Ctx, input: { grantId: number; vestsOn: string }) => {
    const match = (await refusing(() => listTranches(ctx.scope, input.grantId)))
      .find((t) => t.vestsOn === input.vestsOn);
    if (!match) throw new OperationNotFound("No such tranche.");
    await refusing(() => deleteTrancheRecord(ctx.scope, match.id));
    return { message: "Tranche removed." };
  },
});

/* --------------------------- liquidation writes ---------------------------- */

/**
 * Record a payout. THREE SENTENCES, BECAUSE THREE THINGS HAPPENED: money that
 * arrived and was traced, money that arrived on the reader's word, and money not
 * yet arrived are different facts, and one message covering all of them would be
 * the same conflation the figures refuse.
 */
export const addLiquidation = defineOperation({
  name: "addLiquidation",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: LiquidationInput) => `grant:${i.grantId}`,
  run: async (ctx: Ctx, input: LiquidationInput) => {
    const id = await refusing(() => addLiquidationRecord(ctx.scope, input));
    const stored = (await refusing(() => listGrants(ctx.scope)))
      .find((g) => g.id === input.grantId)?.liquidations.find((l) => l.id === id);
    if (!stored) throw new Error(`Liquidation ${id} vanished inside its own transaction.`);
    return {
      id, liquidation: stored,
      message: !input.receivedOn
        ? "Recorded as owed. The units are gone from any Scenario; the money is counted apart from what has arrived."
        : input.transactionId
          ? "Payout recorded and traced to the deposit. Net worth is unchanged — the money was already there."
          : "Payout recorded. No deposit linked, so it rests on your word rather than an import.",
    };
  },
});

/** `grantId`, when given, must own the payout: the API's path names both. */
export const removeLiquidation = defineOperation({
  name: "removeLiquidation",
  permission: "khipu.equity.write",
  kind: "write",
  target: (i: { id: number; grantId?: number }) => `liquidation:${i.id}`,
  run: async (ctx: Ctx, input: { id: number; grantId?: number }) => {
    if (input.grantId !== undefined) {
      const owns = (await ctx.scope.store.liquidations.list())
        .some((l) => l.id === input.id && l.grantId === input.grantId);
      if (!owns) throw new OperationNotFound("No such liquidation.");
    }
    await refusing(() => deleteLiquidationRecord(ctx.scope, input.id));
    return { message: "Payout removed, and the deposit goes back to ordinary spending." };
  },
});

/* ---------------------------------- the jobs ------------------------------- */

const AI_WRITE: readonly Permission[] = ["khipu.ai.write"];

export type NewsCheckResult = { model: string; checkedAt: string; findings: number };
/**
 * Ask a model what happened to a company. The only call that causes a second
 * hop, so it is gated on the EMPLOYER'S own switch, checked on this side of the
 * wire. One check per employer at a time.
 */
export const requestNewsCheck = guarded(
  defineJobOperation<{ id: number }>({
    name: "requestNewsCheck",
    permission: "khipu.equity.write",
    jobKind: EQUITY_JOB_KINDS.news,
    jobTarget: (i) => `employer:${i.id}`,
    phase: "Checking financing news…",
    work: async (scope, _beat, input) => {
      const employer = await employerOf(scope, input.id);
      /* TODAY ONCE, HERE, and passed down: it stamps the check and bounds the
         dates a model may claim, so an announcement "from next week" cannot make
         a current price look stale. */
      const r = await checkFinancingNews(scope, await apiKeyOf(scope), { id: employer.id, name: employer.name }, today());
      return {
        message: `${r.findings.length} announcement${r.findings.length === 1 ? "" : "s"} found.`,
        result: { model: r.model, checkedAt: r.checkedAt, findings: r.findings.length } satisfies NewsCheckResult,
      };
    },
  }),
  AI_WRITE,
  async (ctx, input) => {
    const employer = await employerOf(ctx.scope, input.id).catch(() => {
      throw new OperationNotFound("That employer is not on file.");
    });
    if (!employer.news.watching) {
      throw new OperationRefused(`Financing checks are off for ${employer.name}. ${NEWS_DISCLOSURE}`);
    }
    await apiKeyOf(ctx.scope);
  },
);
