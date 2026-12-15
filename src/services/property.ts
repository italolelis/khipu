/* ---------------------------------------------------------------------------
   PROPERTY, AS A SERVICE (khipu-private#254): properties, their costs and cost proposals,
   their valuations, and the research of a property's value, which is a job.
   Loans and instalments (khipu-private#255) are the last two sections, on the same wrapper and
   the same refusals; `app/property/loan-actions.ts` is their screen adapter.

   WHAT MOVED HERE IS THE BODY OF `app/property/actions.ts` AND THE READS THE TWO
   PROPERTY PAGES MADE FOR THEMSELVES. The domain rules stay in `lib/property`
   (it has its own tests and its own refusals); this file is the seam an action, a
   page and the HTTP API all go through, so the three cannot disagree about what a
   write does or what gets audited.

   THE DOMAIN THROWS PROSE, AND THE WRAPPER NEEDS A TYPE. `lib/property` refuses
   with a plain `Error` whose message is the sentence the reader sees ("The
   contract date is not a real date (use YYYY-MM-DD)."). `refusing` turns exactly
   that — an `Error` and not a subclass — into `OperationRefused`, or
   `OperationNotFound` for a "No such …" (an id that is somebody else's reads the
   same as one that never existed). A TypeError or a driver error is a bug and
   still propagates.

   A MANUAL VALUATION AND A COMPUTED ONE THAT DISAGREE ARE REPORTED, NOT RESOLVED.
   Every property read carries `conflicts` (`lib/property/conflicts.ts`): the
   chosen or newest manual valuation beside each model or index estimate more than
   ten per cent away. The property is still carried at the manual figure.

   RESEARCH IS A JOB (ADR-0009): it calls a model and waits on the network. The
   claim is an Operation, the work is not part of its transaction, and the result
   is read from the job. NOTHING IS SAVED BY RESEARCHING: recording the answer is
   `saveResearchedValuation`, through the same `recordValuation` as every estimate,
   so a researched figure cannot become an asset value by a new door.
--------------------------------------------------------------------------- */
import { getAiConfig, recordCall } from "@/lib/ai/config";
import { researchValuation } from "@/lib/ai/tasks";
import {
  validateValuation, valuationWorthOffering, type CheckedValuation,
} from "@/lib/ai/validate";
import { getProfile, profileBrief } from "@/lib/profile";
import * as property from "@/lib/property";
import { getJurisdiction } from "@/lib/tax/registry";
import { qualify } from "@/lib/tax/pack";
import type {
  CostInput, CostView, DismissedProposal, HoldingReading, InstalmentInput, InstalmentKind,
  InstalmentView, LoanEventInput, LoanInput, LoanScheduleView, LoanView, PropertyInput,
  PropertyView, UnlinkedInstalment, ValuationInput, ValuationView,
} from "@/lib/property";
import { valuationConflicts, type ValuationConflict } from "@/lib/property/conflicts";
import type { CostProposal } from "@/lib/property/detect";
import {
  costOptions, propertyFormOptions, type CostOptions, type PropertyFormOptions,
} from "@/lib/property/options";
import {
  propertyPresentation, toPropertyRow, type PropertyInBase, type PropertyPresentation,
  type PropertyRow,
} from "@/lib/property/present";
import type { InstalmentProposal } from "@/lib/property/series";
import { getCredentials, hasCredentials } from "@/lib/sources/credentials";
import type { Scope } from "@/lib/scope";
import { assertAiEnabled } from "./ai-switch";
import { defineJobOperation, type JobView } from "./jobs";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, type Ctx, type RunOptions,
} from "./operation";

export type {
  CheckedValuation, CostInput, CostView, InstalmentInput, InstalmentKind, InstalmentView,
  LoanEventInput, LoanInput, LoanScheduleView, LoanView, PropertyInput, PropertyRow,
  ValuationConflict, ValuationInput, ValuationView,
};

/* -------------------------------- refusals -------------------------------- */

/** Run domain code, turning its prose refusals into the wrapper's types. */
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof Error && e.constructor === Error) {
      if (/^No such /.test(e.message)) throw new OperationNotFound(e.message);
      throw new OperationRefused(e.message);
    }
    throw e;
  }
}

/* ---------------------------------- reads --------------------------------- */

export type PropertyWithConflicts = PropertyInBase & { conflicts: ValuationConflict[] };

const withConflicts = (p: PropertyInBase): PropertyWithConflicts => ({
  ...p, conflicts: valuationConflicts(p.valuations, p.chosenValuation),
});

/** Every property, converted into the reporting currency where a rate exists. */
export const getProperties = defineOperation({
  name: "getProperties",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Omit<PropertyPresentation, "properties"> & {
    properties: PropertyWithConflicts[];
  }> => {
    const p = await propertyPresentation(ctx.scope);
    return { ...p, properties: p.properties.map(withConflicts) };
  },
});

async function findOne(scope: Scope, id: number): Promise<PropertyWithConflicts> {
  const found = (await propertyPresentation(scope)).properties.find((p) => p.id === id);
  if (!found) throw new OperationNotFound("No such property.");
  return withConflicts(found);
}

/** One property of the owner's. Somebody else's id is "no such property". */
export const getProperty = defineOperation({
  name: "getProperty",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<PropertyWithConflicts> =>
    findOne(ctx.scope, input.id),
});

export type PropertiesPageData = {
  baseCurrency: string;
  rows: PropertyRow[];
  unconvertible: PropertyPresentation["unconvertible"];
  options: PropertyFormOptions;
};

/** What the list page draws: nine fields per property, and the form's options. */
export const getPropertiesPage = defineOperation({
  name: "getPropertiesPage",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<PropertiesPageData> => {
    const p = await propertyPresentation(ctx.scope);
    return {
      baseCurrency: p.baseCurrency, rows: p.properties.map(toPropertyRow),
      unconvertible: p.unconvertible, options: propertyFormOptions(),
    };
  },
});

export type CostProposals = {
  proposals: CostProposal[];
  dismissed: DismissedProposal[];
  series: InstalmentProposal[];
};

/** What Khipu detected in the owner's transactions that might belong to this property. */
export const getCostProposals = defineOperation({
  name: "getCostProposals",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, input: { propertyId: number }): Promise<CostProposals> =>
    refusing(async () => {
      const [proposals, dismissed, series] = await Promise.all([
        property.costProposals(ctx.scope, input.propertyId),
        property.dismissedProposals(ctx.scope, input.propertyId),
        property.instalmentProposals(ctx.scope, input.propertyId),
      ]);
      return { proposals, dismissed, series };
    }),
});

export type PropertyPageData = CostProposals & {
  property: PropertyWithConflicts;
  options: PropertyFormOptions;
  costOptions: CostOptions;
  unlinked: UnlinkedInstalment[];
  aiConnected: boolean;
  holding: HoldingReading;
  /* --- #48 --- */
  /** The one door to this property's tax lines, or null. A link and a label, never a figure. */
  taxRow: PropertyTaxRow | null;
  /* --- end #48 --- */
};

/* --- #48 --- */
export type PropertyTaxRow = { href: string; form: string; year: number };

/**
 * The row a property page carries to its lines in the Tax section, or null.
 *
 * A LINK AND NO FIGURE, BY RULE (spec #43, "Doors in, no tax figures
 * elsewhere"): the page that explains what a flat cost must not also state what
 * it saves in tax, because a figure here would be a second place for it to
 * drift. A property the reader lives in has no letting lines, and a residence
 * with no forms has nowhere to link. The year is the newest ended year the
 * reader's residence has a pack for, else the open year, found WITHOUT building
 * a pack: this page must not pay for every year's lines to draw one link.
 */
async function propertyTaxRow(scope: Scope, id: number, use: string, profileResidence: string | null): Promise<PropertyTaxRow | null> {
  if (use === "home") return null;
  const openYear = new Date().getUTCFullYear();
  const recorded = new Map((await scope.store.tax.residences()).map((r) => [r.year, r]));
  const candidates = [openYear - 1, openYear];
  for (const year of candidates) {
    const r = recorded.get(year);
    const country = r ? (r.changedResidence ? null : r.country) : (year === openYear ? profileResidence : null);
    const forms = country ? getJurisdiction(country) : null;
    if (forms?.code === country && forms.forms) {
      const form = forms.forms.forms.find((f) => f.reading === "property");
      /* A FORM FILED PER PROPERTY OPENS ON THIS PROPERTY'S OWN INSTANCE (`?form=`),
         the key the Tax pack gives it; a property with no line yet falls back to
         the reading's first form there. */
      const ref = form?.per === "property" ? qualify(form.key, { kind: "property", id: String(id) }) : form?.key;
      if (form && ref) return { href: `/tax/${year}/property?form=${encodeURIComponent(ref)}`, form: form.name, year };
    }
  }
  return null;
}
/* --- end #48 --- */

/**
 * Everything the detail page draws. The four reads are hoisted into one
 * `Promise.all`: they share no inputs, and on Postgres awaiting them in turn is
 * four serial round trips to render one page.
 */
export const getPropertyPage = defineOperation({
  name: "getPropertyPage",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number; reading?: string }): Promise<PropertyPageData> => {
    const [found, { residence }] = await Promise.all([findOne(ctx.scope, input.id), getProfile(ctx.scope)]);
    /* EACH READING IS ITS OWN ROUTE (ADR-0030) AND PAYS ONLY FOR WHAT IT SHOWS.
       The suggestions belong to Costs and the unlinked payments to Instalments; the
       other tabs used to compute both on every render. No reading named is the whole
       page. */
    const wants = (r: string) => input.reading === undefined || input.reading === r;
    const none = Promise.resolve([] as never[]);
    const [proposals, dismissed, series, unlinked, aiConnected] = await Promise.all([
      wants("costs") ? property.costProposals(ctx.scope, found.id) : none,
      wants("costs") ? property.dismissedProposals(ctx.scope, found.id) : none,
      wants("costs") ? property.instalmentProposals(ctx.scope, found.id) : none,
      wants("instalments") ? property.unlinkedInstalmentPayments(ctx.scope, found.id) : none,
      hasCredentials(ctx.scope, "openrouter"),
    ]);
    return {
      property: found, options: propertyFormOptions(),
      costOptions: costOptions(found.countryCode, found.region, found.purchasePrice),
      proposals, dismissed, series, unlinked, aiConnected,
      /* THE CLOCK IS READ HERE, once, so the countdown cannot disagree with
         itself across a midnight. THE RESIDENCE IS READ HERE TOO: it, not the
         property's country, declares the holding period (spec #43). */
      holding: property.holdingReading(found, new Date().toISOString().slice(0, 10), residence),
      /* --- #48 --- */
      taxRow: await propertyTaxRow(ctx.scope, found.id, found.use, residence),
      /* --- end #48 --- */
    };
  },
});

/* ------------------------------- the helpers ------------------------------- */

/** The property as the write left it, read inside the write's transaction. */
async function after(ctx: Ctx, id: number): Promise<PropertyWithConflicts> {
  return findOne(ctx.scope, id);
}

/** The cost's property, so a cost write can answer with the property. */
async function costOwner(scope: Scope, costId: number): Promise<PropertyView> {
  for (const p of await property.listProperties(scope)) {
    if (p.costs.some((c) => c.id === costId)) return p;
  }
  throw new OperationNotFound("No such cost.");
}

async function valuationOwner(scope: Scope, valuationId: number): Promise<PropertyView> {
  for (const p of await property.listProperties(scope)) {
    if (p.valuations.some((v) => v.id === valuationId)) return p;
  }
  throw new OperationNotFound("No such valuation.");
}

/**
 * A cost or valuation reached THROUGH a property must belong to that property.
 * The HTTP path names both, and a cost id under the wrong property is "no such
 * cost" — the same answer as one that is somebody else's.
 */
function within(owner: PropertyView, propertyId: number | undefined, what: string): void {
  if (propertyId !== undefined && owner.id !== propertyId) throw new OperationNotFound(`No such ${what}.`);
}

/* --------------------------------- properties ------------------------------ */

export const createProperty = defineOperation({
  name: "createProperty",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { input: PropertyInput }, o: { id: number }) => `property:${o.id}`,
  run: async (ctx: Ctx, i: { input: PropertyInput }) => {
    const id = await refusing(() => property.createProperty(ctx.scope, i.input));
    return { id, message: `${i.input.name.trim()} added.`, property: await after(ctx, id) };
  },
});

export const updateProperty = defineOperation({
  name: "updateProperty",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; patch: Partial<PropertyInput> }) => `property:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; patch: Partial<PropertyInput> }) => {
    await refusing(() => property.updateProperty(ctx.scope, i.id, i.patch));
    const saved = await after(ctx, i.id);
    return { id: i.id, message: `${saved.name} saved.`, property: saved };
  },
});

export const deleteProperty = defineOperation({
  name: "deleteProperty",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number }) => `property:${i.id}`,
  run: async (ctx: Ctx, i: { id: number }) => {
    await refusing(() => property.deleteProperty(ctx.scope, i.id));
    /* Said out loud because the asymmetry surprises people: costs and
       instalments describe the property and go with it, but a loan is a real
       obligation whether or not the thing it bought is still recorded, so it is
       detached rather than deleted. */
    return { message: "Property removed. Any loan against it was kept and detached, not deleted." };
  },
});

/* ----------------------------------- costs --------------------------------- */

const costOf = (p: PropertyView, id: number): CostView => {
  const c = p.costs.find((x) => x.id === id);
  if (!c) throw new Error(`Cost ${id} vanished inside its own transaction.`);
  return c;
};

export const listCosts = defineOperation({
  name: "listCosts",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, i: { propertyId: number }): Promise<{ currency: string; costs: CostView[] }> => {
    const p = await findOne(ctx.scope, i.propertyId);
    return { currency: p.currency, costs: p.costs };
  },
});

export const addCost = defineOperation({
  name: "addCost",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { input: CostInput }, o: { id: number }) => `cost:${o.id}`,
  run: async (ctx: Ctx, i: { input: CostInput }) => {
    const id = await refusing(() => property.addCost(ctx.scope, i.input));
    const p = await findOne(ctx.scope, i.input.propertyId);
    return { id, message: "Cost added.", cost: costOf(p, id), currency: p.currency };
  },
});

export const updateCost = defineOperation({
  name: "updateCost",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; patch: Partial<CostInput>; propertyId?: number }) => `cost:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; patch: Partial<CostInput>; propertyId?: number }) => {
    within(await costOwner(ctx.scope, i.id), i.propertyId, "cost");
    await refusing(() => property.updateCost(ctx.scope, i.id, i.patch));
    const p = await costOwner(ctx.scope, i.id);
    return { id: i.id, message: "Cost saved.", cost: costOf(p, i.id), currency: p.currency };
  },
});

export const removeCost = defineOperation({
  name: "removeCost",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; propertyId?: number }) => `cost:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; propertyId?: number }) => {
    within(await costOwner(ctx.scope, i.id), i.propertyId, "cost");
    await refusing(() => property.deleteCost(ctx.scope, i.id));
    return { message: "Cost removed." };
  },
});

/* ---------------------------- proposals and series ------------------------- */

/** Take a detected charge as a cost. The kind is the reader's choice, re-checked here. */
export const acceptCostProposal = defineOperation({
  name: "acceptCostProposal",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { propertyId: number; key: string; kind: string }, o: { id: number }) => `cost:${o.id}`,
  run: async (ctx: Ctx, i: { propertyId: number; key: string; kind: string }) => {
    const id = await refusing(() => property.acceptCostProposal(ctx.scope, i.propertyId, i.key, i.kind));
    const p = await findOne(ctx.scope, i.propertyId);
    return { id, message: "Recorded as a cost.", cost: costOf(p, id), currency: p.currency };
  },
});

export const acceptInstalmentSeries = defineOperation({
  name: "acceptInstalmentSeries",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { propertyId: number; key: string; kind: InstalmentKind }) => `property:${i.propertyId}`,
  run: async (ctx: Ctx, i: { propertyId: number; key: string; kind: InstalmentKind }) => {
    const written = await refusing(() =>
      property.acceptInstalmentSeries(ctx.scope, i.propertyId, i.key, i.kind));
    return { ids: written, message: `Recorded ${written.length} instalments already paid.` };
  },
});

export const dismissProposal = defineOperation({
  name: "dismissProposal",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { propertyId: number; key: string }) => `property:${i.propertyId}:proposal:${i.key}`,
  run: async (ctx: Ctx, i: { propertyId: number; key: string }) => {
    await refusing(() => property.dismissCostProposal(ctx.scope, i.propertyId, i.key));
    return { message: "Dismissed. You can bring it back below." };
  },
});

export const restoreProposal = defineOperation({
  name: "restoreProposal",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { propertyId: number; key: string }) => `property:${i.propertyId}:proposal:${i.key}`,
  run: async (ctx: Ctx, i: { propertyId: number; key: string }) => {
    await refusing(() => property.restoreCostProposal(ctx.scope, i.propertyId, i.key));
    return { message: "Back in the proposals." };
  },
});

/* -------------------------------- valuations ------------------------------- */

const valuationOf = (p: PropertyView, id: number): ValuationView => {
  const v = p.valuations.find((x) => x.id === id);
  if (!v) throw new Error(`Valuation ${id} vanished inside its own transaction.`);
  return v;
};

export const listValuations = defineOperation({
  name: "listValuations",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, i: { propertyId: number }) => {
    const p = await findOne(ctx.scope, i.propertyId);
    return { valuations: p.valuations, conflicts: p.conflicts, chosenId: p.chosenValuation?.id ?? null };
  },
});

/**
 * Record an estimate. NEVER MARKED ON THE WAY IN: `recordValuation` forces
 * `useForNetWorth` false whatever it is handed, and choosing one is a separate,
 * deliberate act — the whole reason there are two gates rather than one field.
 * The answer carries `conflicts`, so a figure that disagrees with its neighbours
 * is said so in the reply to the write that made it disagree.
 */
export const saveValuation = defineOperation({
  name: "saveValuation",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { input: ValuationInput }, o: { id: number }) => `valuation:${o.id}`,
  run: async (ctx: Ctx, i: { input: ValuationInput }) => {
    const id = await refusing(async () => {
      const owner = (await property.listProperties(ctx.scope)).find((p) => p.id === i.input.propertyId);
      if (!owner) throw new Error("No such property.");
      /* THE PROPERTY'S CURRENCY WHEN NONE IS GIVEN: the domain default is EUR,
         which would label a real's worth of estimate in euros. */
      return property.recordValuation(ctx.scope, { currency: owner.currency, ...i.input });
    });
    const p = await findOne(ctx.scope, i.input.propertyId);
    return {
      id, message: "Valuation recorded.", valuation: valuationOf(p, id), conflicts: p.conflicts,
    };
  },
});

/** Record a researched estimate as `method: "model"`; the method is never the client's. */
export const saveResearchedValuation = defineOperation({
  name: "saveResearchedValuation",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { propertyId: number; found: CheckedValuation }, o: { id: number }) => `valuation:${o.id}`,
  run: async (ctx: Ctx, i: { propertyId: number; found: CheckedValuation }) => {
    const { found } = i;
    if (found.value === null) throw new OperationRefused("There is no researched figure to record.");
    const id = await refusing(async () => {
      const p = (await property.listProperties(ctx.scope)).find((x) => x.id === i.propertyId);
      if (!p) throw new Error("No such property.");
      return property.recordValuation(ctx.scope, {
        propertyId: i.propertyId,
        value: found.value!, low: found.low, high: found.high,
        asOf: found.asOf ?? undefined,
        currency: p.currency,
        method: "model",
        source: found.url ? new URL(found.url).hostname : null,
        url: found.url, confidence: found.confidence, basis: found.basis,
      });
    });
    const p = await findOne(ctx.scope, i.propertyId);
    return {
      id, message: "Recorded as a model estimate. It is not counted as an asset value.",
      valuation: valuationOf(p, id), conflicts: p.conflicts,
    };
  },
});

/** Choose which estimate the property is carried at, or pass null for cost. */
export const chooseValuation = defineOperation({
  name: "chooseValuation",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { propertyId: number; valuationId: number | null }) => `property:${i.propertyId}`,
  run: async (ctx: Ctx, i: { propertyId: number; valuationId: number | null }) => {
    await refusing(async () => {
      if (!(await property.listProperties(ctx.scope)).some((p) => p.id === i.propertyId)) {
        throw new Error("No such property.");
      }
      await property.carryAtValuation(ctx.scope, i.propertyId, i.valuationId);
    });
    return {
      message: i.valuationId === null
        ? "Back to cost, which is a fact you can check against your transactions."
        : "Carried at that valuation. Net worth has moved.",
      property: await after(ctx, i.propertyId),
    };
  },
});

export const removeValuation = defineOperation({
  name: "removeValuation",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; propertyId?: number }) => `valuation:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; propertyId?: number }) => {
    within(await valuationOwner(ctx.scope, i.id), i.propertyId, "valuation");
    await refusing(() => property.deleteValuation(ctx.scope, i.id));
    return { message: "Valuation removed." };
  },
});

/* --------------------------- researching a value --------------------------- */

export type ValuationResearchResult = {
  propertyId: number;
  /**
   * Absent when nothing usable came back, which is the right answer without
   * published evidence. Members the model did not give are absent too, not null:
   * the result is stored as JSON and served as it is (ADR-0009), and a null in a
   * figure is the silence the wire refuses. The screen restores its own nulls.
   */
  found?: Partial<CheckedValuation> & Pick<CheckedValuation, "confidence" | "basis" | "dropped">;
  model: string;
  costUsd: number;
  note: string;
};

/** A checked valuation without its null members; see `ValuationResearchResult.found`. */
function withoutNulls(v: CheckedValuation): NonNullable<ValuationResearchResult["found"]> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null)) as NonNullable<ValuationResearchResult["found"]>;
}

const VALUATION_JOB_KIND = "property-valuation";

const researchJob = defineJobOperation<{ propertyId: number; sendAddress: boolean }>({
  name: "requestValuationResearch",
  permission: "khipu.property.write",
  jobKind: VALUATION_JOB_KIND,
  jobTarget: (i) => String(i.propertyId),
  phase: "Researching what this property might be worth…",
  work: async (scope, _beat, input) => {
    await assertAiEnabled(scope); // the master switch (ai-switch.ts)
    const key = (await getCredentials(scope, "openrouter"))?.apiKey;
    if (!key) throw new Error("No OpenRouter key is connected. Settings → Providers.");

    const found = (await property.listProperties(scope)).find((p) => p.id === input.propertyId);
    if (!found) throw new Error("No such property.");

    /* THE HISTORY IS CONTEXT THE MODEL CANNOT GET FROM A SEARCH. Three estimates
       that disagree say more than the newest one, and a model that can see the
       previous figures will say when it is contradicting them. */
    const history = found.valuations.length
      ? [
          "Estimates already recorded for this property, newest first:",
          ...found.valuations.slice(0, 6).map(
            (v) => `- ${v.asOf}: ${v.value} ${v.currency} (${v.methodLabel})`,
          ),
        ].join("\n")
      : "No estimate has been recorded for this property yet.";

    const parts = [
      found.use ?? "residential",
      found.areaSqm ? `${found.areaSqm} m²` : null,
      found.region ? `region ${found.region}` : null,
      `in ${found.countryCode}`,
      found.contractDate ? `bought ${found.contractDate}` : null,
    ].filter(Boolean).join(", ");

    const r = await researchValuation({
      apiKey: key,
      models: (await getAiConfig(scope)).categoriseModels,
      property: {
        description: parts,
        /* THE ADDRESS IS A SEPARATE DECISION FROM THE QUESTION: sent only when
           the owner said so. Absent is the default. */
        address: input.sendAddress ? found.address : null,
        currency: found.currency,
        /* SO THE MULTIPLICATION HAPPENS IN THE APP; see `valuation-rate.ts`. */
        areaSqm: found.areaSqm,
        history,
        profileBrief: profileBrief(await getProfile(scope)),
      },
    });
    await recordCall(scope, "property-valuation", r, 1);

    const today = new Date().toISOString().slice(0, 10);
    /* THE MULTIPLICATION'S OWN REFUSALS JOIN THE VALIDATOR'S, so the reader is
       told which bound went rather than shown a narrower range as though the
       model had offered one. */
    const checked = validateValuation({ ...r.proposal, dropped: [...r.rateDropped] }, today);
    const usable = valuationWorthOffering(checked) ? checked : null;
    const result: ValuationResearchResult = {
      propertyId: input.propertyId, found: usable ? withoutNulls(usable) : undefined,
      model: r.model, costUsd: r.costUsd,
      note: usable
        ? "Nothing has been saved. A model estimate is shown with its source and never counted as an asset value."
        : "Nothing usable came back. That is the right answer when there is no published evidence for this property.",
    };
    return { message: result.note, result };
  },
});

/**
 * Ask a model what a property might be worth. A job: answers at once with the job
 * to follow. The Permission and the property are checked BEFORE the claim, so a
 * token without `khipu.property.write` or an id that is not the owner's starts
 * nothing and spends nothing.
 */
export async function requestValuationResearch(
  ctx: Ctx, input: { propertyId: number; sendAddress: boolean }, options: RunOptions = {},
): Promise<JobView> {
  assertMay(ctx, "requestValuationResearch", "khipu.property.write");
  if (!(await property.listProperties(ctx.scope)).some((p) => p.id === input.propertyId)) {
    throw new OperationNotFound("No such property.");
  }
  await assertAiEnabled(ctx.scope); // refuse at the request, not as a failed job
  return researchJob(ctx, input, options);
}

/* ---------------------------------------------------------------------------
   LOANS AND INSTALMENTS (khipu-private#255).

   A LOAN IS REACHED BY ITS OWN ID, NOT THROUGH A PROPERTY, because borrowing with
   no property behind it (a car loan) is a loan too. Where the HTTP path does name
   a property, it is checked to exist and be the reader's.

   A PAYMENT AN INSTALMENT OR LOAN EVENT POINTS AT MUST BE THE CALLER'S. The domain
   looks the transaction up through the scope's store, so another user's id reads
   as "No such transaction." and is refused as not found; the tests link one on
   purpose.
--------------------------------------------------------------------------- */

export type LoanRecord = LoanView & { status: "open" | "closed" };
export type InstalmentSeriesInput = Parameters<typeof property.addInstalmentSeries>[1];

async function loanOf(scope: Scope, id: number): Promise<LoanRecord> {
  const found = (await property.listLoans(scope)).find((l) => l.id === id);
  if (!found) throw new OperationNotFound("No such loan.");
  return found;
}

/** A property named on the path must exist and be the reader's. */
async function ownedPropertyId(scope: Scope, id: number): Promise<void> {
  if (!(await property.listProperties(scope)).some((p) => p.id === id)) {
    throw new OperationNotFound("No such property.");
  }
}

/** Every loan of the reader's, repaid ones included; `propertyId` narrows it. */
export const getLoans = defineOperation({
  name: "getLoans",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, i: { propertyId?: number }): Promise<LoanRecord[]> => {
    if (i.propertyId !== undefined) await ownedPropertyId(ctx.scope, i.propertyId);
    const all = await property.listLoans(ctx.scope);
    return i.propertyId === undefined ? all : all.filter((l) => l.propertyId === i.propertyId);
  },
});

export const getLoan = defineOperation({
  name: "getLoan",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, i: { id: number }): Promise<LoanRecord> => loanOf(ctx.scope, i.id),
});

/** One loan's schedule: years always, one year's months when `year` is given. */
export const getLoanSchedule = defineOperation({
  name: "getLoanSchedule",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, i: { id: number; year?: number }): Promise<LoanScheduleView> =>
    refusing(() => property.loanSchedule(ctx.scope, i.id, i.year)),
});

export const createLoan = defineOperation({
  name: "createLoan",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { input: LoanInput }, o: { id: number }) => `loan:${o.id}`,
  run: async (ctx: Ctx, i: { input: LoanInput }) => {
    const id = await refusing(() => property.addLoan(ctx.scope, i.input));
    return { id, message: `${i.input.name.trim()} added.`, loan: await loanOf(ctx.scope, id) };
  },
});

export const updateLoan = defineOperation({
  name: "updateLoan",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; patch: Partial<LoanInput> }) => `loan:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; patch: Partial<LoanInput> }) => {
    await refusing(() => property.updateLoan(ctx.scope, i.id, i.patch));
    const loan = await loanOf(ctx.scope, i.id);
    return { id: i.id, message: `${loan.name} saved.`, loan };
  },
});

/** Mark it repaid. The row stays: a repaid mortgage is history, not a mistake. */
export const closeLoan = defineOperation({
  name: "closeLoan",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number }) => `loan:${i.id}`,
  run: async (ctx: Ctx, i: { id: number }) => {
    await refusing(() => property.closeLoan(ctx.scope, i.id));
    return {
      message: "Loan closed. It stops counting as owed but stays on the record.",
      loan: await loanOf(ctx.scope, i.id),
    };
  },
});

export const removeLoan = defineOperation({
  name: "removeLoan",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number }) => `loan:${i.id}`,
  run: async (ctx: Ctx, i: { id: number }) => {
    await refusing(() => property.deleteLoan(ctx.scope, i.id));
    return { message: "Loan removed, with its disbursements and overpayments." };
  },
});

export const addLoanEvent = defineOperation({
  name: "addLoanEvent",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { input: LoanEventInput }, o: { id: number }) => `loan-event:${o.id}`,
  run: async (ctx: Ctx, i: { input: LoanEventInput }) => {
    const id = await refusing(() => property.addLoanEvent(ctx.scope, i.input));
    const loan = await loanOf(ctx.scope, i.input.loanId);
    const event = loan.events.find((x) => x.id === id);
    if (!event) throw new Error(`Loan event ${id} vanished inside its own transaction.`);
    return { id, message: `${i.input.kind} recorded.`, event, currency: loan.currency, loan };
  },
});

/** `loanId`, when the HTTP path names one, must be the event's own loan. */
export const removeLoanEvent = defineOperation({
  name: "removeLoanEvent",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; loanId?: number }) => `loan-event:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; loanId?: number }) => {
    if (i.loanId !== undefined) {
      const row = await ctx.scope.store.loans.findEvent(i.id);
      if (!row || row.loanId !== i.loanId) throw new OperationNotFound("No such loan event.");
    }
    await refusing(() => property.deleteLoanEvent(ctx.scope, i.id));
    return { message: "Event removed. The balance is recomputed, never stored." };
  },
});

/* -------------------------------- instalments ------------------------------ */

const instalmentOf = (p: PropertyView, id: number): InstalmentView => {
  const x = p.instalments.find((i) => i.id === id);
  if (!x) throw new Error(`Instalment ${id} vanished inside its own transaction.`);
  return x;
};

/** The instalment's property, so a write can answer with the instalment as it now reads. */
async function instalmentOwner(scope: Scope, id: number): Promise<PropertyView> {
  for (const p of await property.listProperties(scope)) {
    if (p.instalments.some((i) => i.id === id)) return p;
  }
  throw new OperationNotFound("No such instalment.");
}

export const listInstalments = defineOperation({
  name: "listInstalments",
  permission: "khipu.property.read",
  kind: "read",
  run: async (ctx: Ctx, i: { propertyId: number }): Promise<{ currency: string; instalments: InstalmentView[] }> => {
    const p = await findOne(ctx.scope, i.propertyId);
    return { currency: p.currency, instalments: p.instalments };
  },
});

export const addInstalment = defineOperation({
  name: "addInstalment",
  permission: "khipu.property.write",
  kind: "write",
  target: (_i: { input: InstalmentInput }, o: { id: number }) => `instalment:${o.id}`,
  run: async (ctx: Ctx, i: { input: InstalmentInput }) => {
    const id = await refusing(() => property.addInstalment(ctx.scope, i.input));
    const p = await findOne(ctx.scope, i.input.propertyId);
    return { id, message: "Instalment added.", instalment: instalmentOf(p, id) };
  },
});

/** A run of equal instalments, which is how a contract actually reads. */
export const addInstalmentSeries = defineOperation({
  name: "addInstalmentSeries",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { input: InstalmentSeriesInput }) => `property:${i.input.propertyId}`,
  run: async (ctx: Ctx, i: { input: InstalmentSeriesInput }) => {
    const ids = await refusing(() => property.addInstalmentSeries(ctx.scope, i.input));
    const p = await findOne(ctx.scope, i.input.propertyId);
    return {
      ids, message: `${ids.length} instalments added.`,
      instalments: ids.map((id) => instalmentOf(p, id)),
    };
  },
});

export const updateInstalment = defineOperation({
  name: "updateInstalment",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; patch: Partial<InstalmentInput> }) => `instalment:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; patch: Partial<InstalmentInput> }) => {
    await refusing(() => property.updateInstalment(ctx.scope, i.id, i.patch));
    const p = await instalmentOwner(ctx.scope, i.id);
    return { id: i.id, message: "Instalment saved.", instalment: instalmentOf(p, i.id) };
  },
});

/** Record what was paid, or pass `paidOn: null` to mark it unpaid again. */
export const setInstalmentPaid = defineOperation({
  name: "setInstalmentPaid",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; paidOn: string | null; paidAmount: number | null }) => `instalment:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; paidOn: string | null; paidAmount: number | null }) => {
    await refusing(() => property.markInstalmentPaid(ctx.scope, i.id, {
      paidOn: i.paidOn, paidAmount: i.paidAmount,
    }));
    const p = await instalmentOwner(ctx.scope, i.id);
    return {
      id: i.id,
      message: i.paidOn === null
        ? "Marked unpaid again."
        : "Recorded. The contract figure is kept beside what you actually paid.",
      instalment: instalmentOf(p, i.id),
    };
  },
});

/**
 * Point an instalment at the bank payment that settled it. SEPARATE FROM
 * `setInstalmentPaid`, which does not take a link and must not start doing so:
 * correcting an amount used to drop the link silently, and the link is what claims
 * the charge, so the payment returned to the spending run rate. The transaction
 * must be the caller's; nothing here links by itself.
 */
export const linkInstalmentPayment = defineOperation({
  name: "linkInstalmentPayment",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number; transactionId: number }) => `instalment:${i.id}`,
  run: async (ctx: Ctx, i: { id: number; transactionId: number }) => {
    await refusing(() => property.linkInstalmentToPayment(ctx.scope, i.id, i.transactionId));
    const p = await instalmentOwner(ctx.scope, i.id);
    return {
      id: i.id,
      message: "Linked. That payment is now claimed by the plan rather than counted as spending.",
      instalment: instalmentOf(p, i.id),
    };
  },
});

export const removeInstalment = defineOperation({
  name: "removeInstalment",
  permission: "khipu.property.write",
  kind: "write",
  target: (i: { id: number }) => `instalment:${i.id}`,
  run: async (ctx: Ctx, i: { id: number }) => {
    await refusing(() => property.deleteInstalment(ctx.scope, i.id));
    return { message: "Instalment removed." };
  },
});
