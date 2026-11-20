"use server";
import { plural } from "@/lib/format";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import type { RuleProposal } from "@/lib/ai/tasks";
import type { CheckedStructure, Verdict } from "@/lib/ai/validate";
import type { StructurePick } from "@/lib/ai/structure";
import {
  acceptCategorySuggestions, acceptRuleProposals, acceptStructureProposals, availableModels as models,
  awaitJobResult, connectOpenRouter as connect, previewPortfolioSnapshot as portfolioPreview,
  previewSnapshot as snapshotPreview, requestCategorySuggestions, requestRuleSuggestions,
  requestStructureSuggestions, resolveHeldProposals, saveAiModels as saveModels, sortUncategorised,
  type CategorySuggestion, type CategorySuggestionResult, type RuleSuggestionResult,
  type StructureSuggestionResult,
} from "@/services/ai";
import { JobBusy } from "@/services/jobs";
import { OperationRefused, sessionContext } from "@/services/operation";

export type { CategorySuggestion };

/* ---------------------------------------------------------------------------
   THESE ARE ADAPTERS NOW (khipu-private#250): each one resolves the session, calls the
   Operation in `src/services/ai.ts` and shapes the answer for the component.
   Whatever a suggestion does, and every rule about what the model may be asked
   or allowed to write, lives there — read its header before adding anything here.

   THE SUGGESTIONS START A JOB AND WAIT FOR IT IN THIS PROCESS, so the panel keeps
   its one-click behaviour while an agent over HTTP gets the `202`. The wait is a
   loop in the server, not a client poll, so it does not re-render the page.
   A refusal (not connected, nothing to suggest) and a run already in flight come
   back as `{ ok: false, message }`, as they always did.
--------------------------------------------------------------------------- */

type Failed = { ok: false; message: string };

/** A refusal is an answer for the reader; anything else is a bug and propagates. */
const fail = (e: unknown): Failed => {
  if (e instanceof OperationRefused || e instanceof JobBusy) return { ok: false, message: e.message };
  throw e;
};

const paths = () => {
  revalidatePath("/"); revalidatePath("/transactions"); revalidatePath("/settings");
};

export async function connectOpenRouter(fd: FormData) {
  const scope = await currentScope();
  try {
    const { label } = await connect(sessionContext(scope), { apiKey: String(fd.get("apiKey") ?? "") });
    revalidatePath("/settings");
    return { ok: true as const, message: `Connected · ${label}` };
  } catch (e) {
    return fail(e);
  }
}

export async function saveAiModels(fd: FormData) {
  const scope = await currentScope();
  const parse = (v: FormDataEntryValue | null) =>
    String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  await saveModels(sessionContext(scope), {
    categoriseModels: parse(fd.get("categoriseModels")),
    adviseModels: parse(fd.get("adviseModels")),
  });
  revalidatePath("/settings");
  return { ok: true as const, message: "Models saved." };
}

export async function availableModels() {
  const scope = await currentScope();
  return models(sessionContext(scope), undefined);
}

/**
 * Ask the model for RULES covering the uncategorised tail.
 * Nothing is written — the proposals come back for review.
 */
export async function suggestRules(): Promise<
  | { ok: true; proposals: RuleProposal[]; verdicts: Verdict[]; model: string; cost: number }
  | Failed
> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    const job = await requestRuleSuggestions(ctx, undefined);
    const r = await awaitJobResult<RuleSuggestionResult>(ctx, job);
    return {
      ok: true, proposals: r.ruleProposals, verdicts: r.ruleProposals.map((p) => p.verdict),
      model: r.model, cost: r.costUsd,
    };
  } catch (e) {
    return fail(e);
  }
}

/** Persist approved proposals as real rules, then re-apply across history. */
export async function acceptProposals(proposals: RuleProposal[]) {
  const scope = await currentScope();
  try {
    const r = await acceptRuleProposals(sessionContext(scope), {
      proposals: proposals.map((p) => ({
        pattern: p.pattern, category: p.category, bucket: p.bucket, reasoning: p.reasoning,
      })),
    });
    paths();
    return {
      ok: true as const,
      message: `${r.rulesAdded} rules added · ${r.recategorised} transactions recategorised.`,
    };
  } catch (e) {
    return fail(e);
  }
}

/** Exactly what the analysis transmits, for the settings disclosure. */
export async function previewSnapshot() {
  const scope = await currentScope();
  return (await snapshotPreview(sessionContext(scope), undefined)).snapshot;
}

/** The allocation table specifically, which is a subset of the above. */
export async function previewPortfolioSnapshot() {
  const scope = await currentScope();
  return (await portfolioPreview(sessionContext(scope), undefined)).snapshot;
}

export async function suggestCategories(): Promise<
  | { ok: true; suggestions: CategorySuggestion[]; model: string; cost: number; warnings: string[] }
  | Failed
> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    const job = await requestCategorySuggestions(ctx, undefined);
    const r = await awaitJobResult<CategorySuggestionResult>(ctx, job);
    return { ok: true, suggestions: r.categoryProposals, model: r.model, cost: r.costUsd, warnings: r.warnings };
  } catch (e) {
    return fail(e);
  }
}

/** Apply accepted suggestions. Nothing is written before this is called. */
export async function acceptCategories(
  picks: Array<{ merchant: string; categoryId: string }>,
) {
  const scope = await currentScope();
  try {
    const { filed } = await acceptCategorySuggestions(sessionContext(scope), { picks });
    paths();
    return { ok: true as const, message: `Filed ${plural(filed, "transaction")}.` };
  } catch (e) {
    return fail(e);
  }
}

export async function suggestStructure(): Promise<
  | { ok: true; proposals: CheckedStructure[]; flags: string[]; model: string; cost: number }
  | Failed
> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    const job = await requestStructureSuggestions(ctx, undefined);
    const r = await awaitJobResult<StructureSuggestionResult>(ctx, job);
    return { ok: true, proposals: r.structureProposals, flags: r.flags, model: r.model, cost: r.costUsd };
  } catch (e) {
    return fail(e);
  }
}

/** Apply what the reader accepted. Nothing is written before this is called. */
export async function acceptStructure(picks: StructurePick[]) {
  const scope = await currentScope();
  try {
    const r = await acceptStructureProposals(sessionContext(scope), { picks });
    paths();
    const parts: string[] = [];
    if (r.created) parts.push(`${r.created} categor${r.created === 1 ? "y" : "ies"} added`);
    if (r.moved) parts.push(`${r.moved} moved under a parent`);
    return {
      ok: true as const,
      message: parts.length
        ? `${parts.join(" · ")}. No transaction changed bucket.`
        : "Nothing was applied.",
      refused: r.refused,
    };
  } catch (e) {
    return { ...fail(e), refused: [] as string[] };
  }
}

/**
 * Have the model sort what is uncategorised (ADR-0031): confident patterns become
 * unconfirmed model Rules, the rest come back as proposals. The work, and every
 * limit on what the model may write, is in `sortUncategorised`.
 */
export async function sortUncategorisedAction(): Promise<
  | { ok: true; rulesWritten: number; filed: number; held: number; message: string }
  | Failed
> {
  const scope = await currentScope();
  try {
    const r = await sortUncategorised(sessionContext(scope), undefined);
    paths();
    return {
      ok: true, rulesWritten: r.rulesWritten, filed: r.filed, held: r.proposals.length,
      message: `${plural(r.rulesWritten, "rule")} written, ${plural(r.filed, "transaction")} filed, ${r.proposals.length} held for review.`,
    };
  } catch (e) {
    return fail(e);
  }
}

/**
 * The reader's decision on what a sort held back: approve (a Rule in the reader's
 * name, applied across history) or dismiss (nothing written). Both leave the list.
 */
export async function resolveHeldAction(patterns: string[], approve: boolean): Promise<
  { ok: true; message: string } | Failed
> {
  const scope = await currentScope();
  try {
    const r = await resolveHeldProposals(sessionContext(scope), { patterns, approve });
    paths();
    return {
      ok: true,
      message: approve
        ? `${plural(r.rulesAdded, "rule")} added, ${plural(r.recategorised, "transaction")} re-filed.`
        : `${plural(patterns.length, "proposal")} dismissed.`,
    };
  } catch (e) {
    return fail(e);
  }
}
