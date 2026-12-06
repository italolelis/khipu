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

   WHICH JURISDICTION. The open year's residence, else the latest recorded one:
   the forms being prepared now are the reader's current country's. A country
   whose pack declares no classifications refuses every write here.
--------------------------------------------------------------------------- */

import { researchFundTypes } from "@/lib/ai/tasks";
import { getAiConfig, recordCall } from "@/lib/ai/config";
import { investmentFacts } from "@/lib/tax/investment-facts";
import { taxYearOf } from "@/lib/tax/pack";
import { getJurisdiction } from "@/lib/tax/registry";
import type { ClassificationValue, FormsPack, Jurisdiction } from "@/lib/tax/types";
import type { Scope } from "@/lib/scope";
import { today } from "@/lib/subscriptions/cadence";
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
  /** A model's proposal awaiting the reader. */
  proposal: { value: string; citation: string | null } | null;
};

export type TaxClassifications = {
  jurisdiction: { code: string; name: string };
  values: ClassificationValue[];
  securities: TaxClassificationRow[];
};

async function classifying(scope: Scope): Promise<{ jurisdiction: Jurisdiction; forms: FormsPack & { classifications: ClassificationValue[] } }> {
  const openYear = taxYearOf(today());
  const recorded = (await scope.store.tax.residences()).sort((a, b) => b.year - a.year);
  const code = recorded.find((r) => r.year === openYear)?.country
    ?? (await scope.store.meta.read())?.residence
    ?? recorded[0]?.country
    ?? null;
  if (!code) throw new OperationRefused("No country of residence is set, so Khipu cannot tell which tax classification applies.");
  const jurisdiction = getJurisdiction(code);
  const forms = jurisdiction.forms;
  if (jurisdiction.code !== code || !forms?.classifications?.length) {
    throw new OperationRefused(`The tax forms for ${code} classify no securities.`);
  }
  return { jurisdiction, forms: forms as FormsPack & { classifications: ClassificationValue[] } };
}

async function rows(scope: Scope): Promise<TaxClassifications> {
  const { jurisdiction, forms } = await classifying(scope);
  const facts = await investmentFacts(scope, { code: jurisdiction.code, currency: jurisdiction.currency, forms });
  const securities = [...facts.securities.values()]
    .filter((s) => !s.id.startsWith("coin:"))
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
  run: async (ctx: Ctx, _input: undefined): Promise<TaxClassifications> => rows(ctx.scope),
});

/** The reader's own classification of one security. Final: no proposal overwrites it. */
export const setTaxClassification = defineOperation<
  { securityId: string; value: string },
  { securityId: string; value: string; provenance: "READER" }
>({
  name: "setTaxClassification",
  permission: "khipu.tax.write",
  kind: "write",
  target: (i) => `tax-classification:${i.securityId}`,
  run: async (ctx, { securityId, value }) => {
    const { jurisdiction, forms } = await classifying(ctx.scope);
    if (!forms.classifications.some((c) => c.value === value)) {
      throw new OperationRefused(`${value} is not a ${jurisdiction.name} tax classification.`);
    }
    const known = (await rows(ctx.scope)).securities.some((s) => s.securityId === securityId);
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
  { securityIds: string[] },
  { confirmed: number }
>({
  name: "confirmTaxClassifications",
  permission: "khipu.tax.write",
  kind: "write",
  target: () => "tax-classifications",
  changed: (out) => out.confirmed > 0,
  run: async (ctx, { securityIds }) => {
    if (!securityIds.length) throw new OperationRefused("Name the proposals to confirm.");
    const { jurisdiction } = await classifying(ctx.scope);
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

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

/**
 * Ask a model, with web search, what type of fund each unclassified security is.
 * Writes PROPOSALS only (unconfirmed, with their citation), never over the
 * reader's choice or a confirmed one. A proposal citing no https document, for an
 * ISIN not asked about, or with a value the pack does not declare, is dropped.
 */
export const proposeTaxClassifications = guarded(
  defineJobOperation<void>({
    name: "proposeTaxClassifications",
    permission: "khipu.ai.write",
    jobKind: TAX_CLASSIFICATION_JOB_KIND,
    phase: "Researching what type of fund each security is…",
    work: async (scope) => {
      const { jurisdiction, forms } = await classifying(scope);
      const asked = (await rows(scope)).securities
        .filter((s) => s.isin && ISIN.test(s.isin) && !s.classification);
      if (!asked.length) return { message: "Every security is already classified.", result: { proposed: 0 } };
      const cfg = await getAiConfig(scope);
      const r = await researchFundTypes({
        apiKey: await apiKeyOf(scope), models: cfg.categoriseModels,
        securities: asked.map((s) => ({ isin: s.isin!, name: s.name })),
      });
      await recordCall(scope, "tax-classification", r, asked.length);
      const byIsin = new Map(asked.map((s) => [s.isin!, s]));
      const values = new Set(forms.classifications.map((c) => c.value));
      let proposed = 0;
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
      return {
        message: `${proposed} classification${proposed === 1 ? "" : "s"} proposed, to confirm.`,
        result: { proposed },
      };
    },
  }),
  ["khipu.tax.read"],
  async (ctx) => { await classifying(ctx.scope); await apiKeyOf(ctx.scope); },
);
