"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import {
  availableModels as models, connectOpenRouter as connect, previewPortfolioSnapshot as portfolioPreview,
  previewSnapshot as snapshotPreview, saveAiModels as saveModels,
} from "@/services/ai";
import { JobBusy } from "@/services/jobs";
import { OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THESE ARE ADAPTERS NOW (khipu-private#250): each one resolves the session, calls the
   Operation in `src/services/ai.ts` and shapes the answer for the component. The
   rule, category and structure suggestions and the model's sorting went with #178
   (ADR-0043); what is left is the model settings, which #180 removes.
   A refusal comes back as `{ ok: false, message }`.
--------------------------------------------------------------------------- */

type Failed = { ok: false; message: string };

/** A refusal is an answer for the reader; anything else is a bug and propagates. */
const fail = (e: unknown): Failed => {
  if (e instanceof OperationRefused || e instanceof JobBusy) return { ok: false, message: e.message };
  throw e;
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
