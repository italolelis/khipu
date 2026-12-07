/* ---------------------------------------------------------------------------
   TAX CLASSIFICATION, AS A SERVICE (#47, ADR-0036, ADR-0031).

   WHAT A SECURITY IS FOR ONE COUNTRY'S TAX: for Germany, which of the five fund
   types of §2 InvStG it is, or not a fund. Nothing a broker exports says it, and
   it decides a line and a partial exemption, so it is held per person, per
   security, per jurisdiction, with who said so.

   THREE AUTHORS, AND THE ORDER IS ADR-0031's. The reader's own choice
   (`READER`) is final and nothing overwrites it. A model may PROPOSE (`MODEL`),
   only where nothing is recorded or an earlier proposal still waits, and a
   proposal counts for nothing until the reader confirms it; it carries the
   document it cites so the reader can check before they do. `SOURCE` is kept for
   an adapter that states it; none does yet. Confirming is one action over many
   proposals, because a portfolio of twenty funds is twenty identical clicks
   otherwise.

   WHICH JURISDICTION: THE ONE THE PACK YEAR WAS PREPARED UNDER, read through
   `lib/tax/residence.ts` as the pack itself reads it, and the open year's when
   no year is named. It used to be the open year's residence, else the latest one
   recorded: a reader who had moved could not classify the funds on last year's
   German forms because this year's country classifies nothing, and a reader
   with no residence this year was handed whichever country was recorded last,
   which is the guess `residence.ts` exists to refuse. A country whose pack
   declares no classifications refuses every write here.
--------------------------------------------------------------------------- */

import { researchClassifications } from "@/lib/ai/tasks";
import { getAiConfig, recordCall } from "@/lib/ai/config";
import { investmentFacts } from "@/lib/tax/investment-facts";
import { taxYearOf } from "@/lib/tax/pack";
import { countryName, getJurisdiction } from "@/lib/tax/registry";
import { residenceFor } from "@/lib/tax/residence";
import { isIsin } from "@/lib/security-id";
import type { ClassificationValue, FormsPack, Jurisdiction, TaxProposal } from "@/lib/tax/types";
import type { Scope } from "@/lib/scope";
import { today } from "@/lib/clock";
import { apiKeyOf, guarded } from "./ai";
import { defineJobOperation } from "./jobs";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

export const TAX_CLASSIFICATION_JOB_KIND = "ai-tax-classifications";

/** One security the reader holds or held, as the classification screen shows it. */
export type TaxClassificationRow = {
  securityId: string;
  name: string;
  isin: string | null;
  /** What the Source said it is (`stock`, `equity-etf`...), which is not a classification. */
  assetClass: string | null;
  /** What counts: the reader's, or a model's the reader confirmed. Null when nothing does. */
  classification: { value: string; provenance: "SOURCE" | "READER" | "MODEL" } | null;
  /** A proposal awaiting the reader: a model's, or the Source's label through the pack's map. Only a model's is confirmed by `confirmTaxClassifications`. */
  proposal: TaxProposal | null;
};

export type TaxClassifications = {
  jurisdiction: { code: string; name: string };
  values: ClassificationValue[];
  securities: TaxClassificationRow[];
};

/** Which Tax year's residence decides the jurisdiction; the open year's when absent. */
export type ClassificationYear = { year?: number };

async function classifying(
  scope: Scope, year?: number,
): Promise<{ jurisdiction: Jurisdiction; forms: FormsPack & { classifications: ClassificationValue[] } }> {
  const openYear = taxYearOf(today());
  const asked = year ?? openYear;
  if (!Number.isInteger(asked) || asked > openYear) throw new OperationNotFound(`${asked} is not a Tax year that has begun.`);
  const residence = await residenceFor(scope, asked, openYear);
  const code = residence.country;
  if (!code) {
    throw new OperationRefused(asked === openYear
      ? "No country of residence is set, so Khipu cannot tell which tax classification applies."
      : `No residence is recorded for ${asked}, so Khipu cannot tell which tax classification applies.`);
  }
  if (residence.changedResidence) {
    throw new OperationRefused(`You moved country in ${asked}, and Khipu does not prepare a year split between two countries.`);
  }
  const jurisdiction = getJurisdiction(code);
  const forms = jurisdiction.forms;
  if (jurisdiction.code !== code || !forms?.classifications?.length) {
    throw new OperationRefused(`The tax forms for ${countryName(code)} classify no securities.`);
  }
  return { jurisdiction, forms: forms as FormsPack & { classifications: ClassificationValue[] } };
}

async function rows(scope: Scope, year?: number): Promise<TaxClassifications> {
  const { jurisdiction, forms } = await classifying(scope, year);
  const facts = await investmentFacts(scope, { code: jurisdiction.code, currency: jurisdiction.currency, forms });
  const securities = [...facts.securities.values()]
    .filter((s) => !s.coin)
    .map((s) => ({
      securityId: s.id, name: s.name, isin: s.isin, assetClass: s.assetClass,
      classification: s.classification, proposal: s.proposal,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { jurisdiction: { code: jurisdiction.code, name: jurisdiction.name }, values: forms.classifications, securities };
}

/** Every security the reader holds or held, with its classification, any proposal, and the values to pick from. */
export const getTaxClassifications = defineOperation({
  name: "getTaxClassifications",
  permission: "khipu.tax.read",
  kind: "read",
  run: async (ctx: Ctx, input: ClassificationYear | undefined): Promise<TaxClassifications> => rows(ctx.scope, input?.year),
});

/** The reader's own classification of one security. Final: no proposal overwrites it. */
export const setTaxClassification = defineOperation<
  { securityId: string; value: string } & ClassificationYear,
  { securityId: string; value: string; provenance: "READER" }
>({
  name: "setTaxClassification",
  permission: "khipu.tax.write",
  kind: "write",
  target: (i) => `tax-classification:${i.securityId}`,
  run: async (ctx, { securityId, value, year }) => {
    const { jurisdiction, forms } = await classifying(ctx.scope, year);
    if (!forms.classifications.some((c) => c.value === value)) {
      throw new OperationRefused(`${value} is not a ${jurisdiction.name} tax classification.`);
    }
    const known = (await rows(ctx.scope, year)).securities.some((s) => s.securityId === securityId);
    if (!known) throw new OperationNotFound("No such security among yours.");
    await ctx.scope.store.tax.setClassification({
      securityId, jurisdiction: jurisdiction.code, value, provenance: "READER", confirmed: true,
      citation: null, setAt: new Date().toISOString(),
    });
    return { securityId, value, provenance: "READER" };
  },
});

/** Confirm a model's proposals, many at once. A security with no waiting proposal is refused, naming it. */
export const confirmTaxClassifications = defineOperation<
  { securityIds: string[] } & ClassificationYear,
  { confirmed: number }
>({
  name: "confirmTaxClassifications",
  permission: "khipu.tax.write",
  kind: "write",
  target: () => "tax-classifications",
  changed: (out) => out.confirmed > 0,
  run: async (ctx, { securityIds, year }) => {
    if (!securityIds.length) throw new OperationRefused("Name the proposals to confirm.");
    const { jurisdiction } = await classifying(ctx.scope, year);
    const stored = new Map((await ctx.scope.store.tax.classifications(jurisdiction.code)).map((c) => [c.securityId, c]));
    const waiting = securityIds.map((id) => stored.get(id));
    const missing = securityIds.filter((_, i) => {
      const c = waiting[i];
      return !c || c.provenance !== "MODEL" || c.confirmed;
    });
    if (missing.length) throw new OperationRefused(`No proposal waits for ${missing.join(", ")}.`);
    for (const c of waiting) await ctx.scope.store.tax.setClassification({ ...c!, confirmed: true });
    return { confirmed: waiting.length };
  },
});

/* ------------------------------ the proposal ------------------------------ */

/** What a model is told the values mean: the pack's own, or no proposals at all. */
function briefOf(jurisdiction: Jurisdiction, forms: FormsPack): string {
  if (!forms.classificationBrief) {
    throw new OperationRefused(`The tax forms for ${jurisdiction.name} say nothing a model could classify by, so only you can classify.`);
  }
  return forms.classificationBrief;
}


/**
 * How many securities one call asks about. THE FIRST VERSION ASKED EVERY ONE IN A
 * SINGLE CALL with a 2,500-token budget: a reasoning model reading thirty-odd
 * funds spent the whole budget thinking, answered nothing, and the job failed
 * with no proposal at all. Eight per call is small enough to answer inside the
 * budget the other batched tasks use (`researchClassifications`), and a batch
 * that fails costs only its own eight.
 */
export const CLASSIFICATION_BATCH = 8;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What the job says when it ends: proposals, the securities left to the reader, and any batch that failed. */
function outcomeOf(proposed: number, uncited: number, unanswered: number, reason: string | null): string {
  const parts = [proposed > 0
    ? `${proposed} proposed. Review them below and save.`
    : "Nothing proposed."];
  if (uncited > 0) {
    parts.push(`${uncited} had no document the model could cite, so ${plural(uncited, "it is", "they are")} yours to choose.`);
  }
  if (unanswered > 0) {
    parts.push(`${unanswered} ${plural(unanswered, "was", "were")} not answered (${reason}); ask again for those.`);
  }
  return parts.join(" ");
}

/**
 * Ask a model, with web search, what type of fund each unclassified security is,
 * `CLASSIFICATION_BATCH` at a time, beating "batch i of n" so the screen can say
 * how far it is. Writes PROPOSALS only (unconfirmed, with their citation), never
 * over the reader's choice or a confirmed one. A proposal citing no https
 * document, for an ISIN not asked about, or with a value the pack does not
 * declare, is dropped. A failed batch is counted and named in the message; only
 * when EVERY batch fails does the job fail, with the model's own reason, because
 * a "done" with nothing in it is the silence this replaced.
 */
export const proposeTaxClassifications = guarded(
  defineJobOperation<ClassificationYear | undefined>({
    name: "proposeTaxClassifications",
    permission: "khipu.ai.write",
    jobKind: TAX_CLASSIFICATION_JOB_KIND,
    phase: "Researching what type of fund each security is…",
    work: async (scope, beat, input) => {
      const { jurisdiction, forms } = await classifying(scope, input?.year);
      const brief = briefOf(jurisdiction, forms);
      const asked = (await rows(scope, input?.year)).securities
        .filter((s) => isIsin(s.isin) && !s.classification);
      if (!asked.length) return { message: "Every security is already classified.", result: { proposed: 0 } };
      const cfg = await getAiConfig(scope);
      const apiKey = await apiKeyOf(scope);
      const values = new Set(forms.classifications.map((c) => c.value));
      const batches: Array<typeof asked> = [];
      for (let i = 0; i < asked.length; i += CLASSIFICATION_BATCH) batches.push(asked.slice(i, i + CLASSIFICATION_BATCH));

      let proposed = 0, uncited = 0, unanswered = 0;
      const failures: string[] = [];
      for (const [i, batch] of batches.entries()) {
        await beat({ phase: `Researching batch ${i + 1} of ${batches.length}`, done: i, total: batches.length });
        let r;
        try {
          r = await researchClassifications({
            apiKey, models: cfg.categoriseModels,
            brief, values: [...values],
            securities: batch.map((s) => ({ isin: s.isin!, name: s.name })),
          });
        } catch (e) {
          failures.push(e instanceof Error ? e.message : String(e));
          unanswered += batch.length;
          continue;
        }
        await recordCall(scope, "tax-classification", r, batch.length);
        const byIsin = new Map(batch.map((s) => [s.isin!, s]));
        for (const p of r.classifications) {
          const s = byIsin.get(p.isin);
          if (!s || !values.has(p.value) || !/^https:\/\/\S+$/.test(p.citation)) continue;
          await scope.store.tax.setClassification({
            securityId: s.securityId, jurisdiction: jurisdiction.code, value: p.value, provenance: "MODEL",
            confirmed: false, citation: p.citation, setAt: new Date().toISOString(),
          });
          byIsin.delete(p.isin);
          proposed++;
        }
        uncited += byIsin.size;
      }
      if (failures.length === batches.length) throw new Error(failures[0]);
      await beat({ done: batches.length, total: batches.length });
      return {
        message: outcomeOf(proposed, uncited, unanswered, failures[0] ?? null),
        result: { proposed, uncited, unanswered },
      };
    },
  }),
  ["khipu.tax.read"],
  async (ctx, input) => {
    const { jurisdiction, forms } = await classifying(ctx.scope, input?.year);
    briefOf(jurisdiction, forms);
    await apiKeyOf(ctx.scope);
  },
);
