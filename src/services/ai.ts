/* ---------------------------------------------------------------------------
   KHIPU'S OWN AI, AS A SERVICE (khipu-private#250), WHAT IS LEFT OF IT. The rule,
   category and structure suggestions, their acceptances and the model's sorting of
   the uncategorised tail (`sortUncategorised`) were removed by #178: Khipu calls no
   model (ADR-0043), and a reader who wants help points their own agent at
   `create_rule`. What stays is shared by the model calls other lanes are removing
   (#179, #180): the key check, the job wrapper, the in-process wait, the model
   settings and the snapshot previews.

   PERMISSIONS, AND WHY A JOB HAS COMPANIONS.
     - A model job is `khipu.ai.write`: it spends the owner's money and sends data
       to a third party. `guarded` adds the reads its result stands for, so a token
       that cannot read something cannot read it through a model's answer.
     - The two snapshot previews are `khipu.read`, not `khipu.ai.read`: the text
       is the figures brief — balances, holdings — that would be sent, so it needs
       to be readable only by whoever may read all of it.
     - Saving the OpenRouter key is `sessionOnly` (ADR-0010: a credential handed
       to an agent passes through a model's context) and is not in the spec.

   A PRECONDITION THAT CANNOT BE MET REFUSES BEFORE A JOB IS CLAIMED. "OpenRouter
   is not connected" is a 422 with no job and no model call, rather than a `202`
   followed by a failure.
--------------------------------------------------------------------------- */
import { checkKey, listModels, type ModelInfo } from "@/lib/ai/client";
import { getAiConfig, setAiConfig } from "@/lib/ai/config";
import { previewAdvicePrompt } from "@/lib/ai/advice";
import { portfolioSnapshot } from "@/lib/ai/portfolio-brief";
import { getCredentials, saveCredentials, setStatus } from "@/lib/sources/credentials";
import type { Scope } from "@/lib/scope";
import { assertAiEnabled } from "./ai-switch";
import { getJob, getJobResult, type JobView } from "./jobs";
import {
  assertMay, defineOperation, OperationRefused, PermissionDenied,
  isFirstParty, type Ctx, type Operation, type Permission, type RunOptions,
} from "./operation";

/** The credential name of the model provider; Review asks the same question of it. */
export const AI_PROVIDER = "openrouter";
const AI = AI_PROVIDER;

/* ------------------------------- the helpers ------------------------------- */

/** The key, or a refusal a reader can act on. */
export async function apiKeyOf(scope: Scope): Promise<string> {
  await assertAiEnabled(scope); // the master switch, before the key is even read (ai-switch.ts)
  let creds;
  try { creds = await getCredentials(scope, AI); } catch (e) {
    throw new OperationRefused(e instanceof Error ? e.message : "OpenRouter's key cannot be read.");
  }
  if (!creds?.apiKey) throw new OperationRefused("OpenRouter is not connected.");
  return creds.apiKey;
}

/**
 * Wrap a job Operation with what `defineJobOperation` cannot say: companion
 * Permissions, and a precondition that refuses BEFORE the job is claimed. The
 * wrapper checks first, so a refused caller costs no job row and no model call.
 */
export function guarded<I>(
  op: Operation<I, JobView>,
  also: readonly Permission[],
  precheck: (ctx: Ctx, input: I) => Promise<void>,
): Operation<I, JobView> {
  const call = async (ctx: Ctx, input: I, options?: RunOptions): Promise<JobView> => {
    /* The Operation's own Permission first, so the message names what is missing
       in the order a reader would fix it, and a companion is never reported for a
       caller who lacks the main one. */
    assertMay(ctx, op.operationName, op.permission);
    for (const p of also) assertMay(ctx, op.operationName, p);
    await precheck(ctx, input);
    return op(ctx, input, options);
  };
  return Object.assign(call, {
    operationName: op.operationName, permission: op.permission, kind: op.kind,
    sessionOnly: op.sessionOnly,
  });
}

export const READS: readonly Permission[] = ["khipu.transactions.read", "khipu.categories.read"];

/* ------------------------- waiting, for the server action ------------------ */

const POLL_MS = 250;
/** Longer than a heartbeat can keep a dead job alive (`STALE_AFTER_SECONDS` is 120). */
const WAIT_LIMIT_MS = 5 * 60_000;

/**
 * Wait IN PROCESS for a job to finish and return its result. For the server
 * action only: it keeps the screen's one-click behaviour while the work is a job.
 * It reads through the Operations, so the session's own Permissions apply.
 */
export async function awaitJobResult<T>(ctx: Ctx, job: JobView): Promise<T> {
  const started = Date.now();
  for (;;) {
    const now = await getJob(ctx, { id: job.id });
    if (now.status === "done") return (await getJobResult(ctx, { id: job.id })).result as T;
    if (now.status !== "running") throw new OperationRefused(now.message ?? "The model call failed.");
    if (Date.now() - started > WAIT_LIMIT_MS) throw new OperationRefused("The model call took too long.");
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/* --------------------------------- models ---------------------------------- */

export type AiModelSelection = { categoriseModels: string[]; adviseModels: string[] };

export const getAiModels = defineOperation({
  name: "getAiModels",
  permission: "khipu.ai.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<AiModelSelection> => {
    const cfg = await getAiConfig(ctx.scope);
    return { categoriseModels: cfg.categoriseModels, adviseModels: cfg.adviseModels };
  },
});

/** Choose the models, first preferred and the rest fallbacks. Replaces both lists. */
export const saveAiModels = defineOperation<AiModelSelection, AiModelSelection>({
  name: "saveAiModels",
  permission: "khipu.ai.write",
  kind: "write",
  target: () => "ai-models",
  run: async (ctx, input) => {
    const clean = (l: string[]) => l.map((x) => x.trim()).filter(Boolean);
    const next = await setAiConfig(ctx.scope, {
      categoriseModels: clean(input.categoriseModels), adviseModels: clean(input.adviseModels),
    });
    return { categoriseModels: next.categoriseModels, adviseModels: next.adviseModels };
  },
});

/** The models OpenRouter offers for structured output; empty when no key is stored. */
export const availableModels = defineOperation({
  name: "availableModels",
  permission: "khipu.ai.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ModelInfo[]> => {
    let creds;
    try { creds = await getCredentials(ctx.scope, AI); } catch { return []; }
    if (!creds?.apiKey) return [];
    try { return await listModels(creds.apiKey); } catch { return []; }
  },
});

/* -------------------------------- the key ---------------------------------- */

/**
 * Store an OpenRouter key that `connectOpenRouter` has already verified. The
 * write half of the pair, `sessionOnly` for the same reason (ADR-0010).
 */
export const saveOpenRouterKey = defineOperation<{ apiKey: string; detail: string }, { sealed: true }>({
  name: "saveOpenRouterKey",
  permission: "khipu.ai.write",
  kind: "write",
  sessionOnly: true,
  target: () => "ai-key",
  run: async (ctx, { apiKey, detail }) => {
    await saveCredentials(ctx.scope, AI, { apiKey });
    await setStatus(ctx.scope, AI, "connected", detail, true);
    return { sealed: true };
  },
});

/**
 * Verify and store the OpenRouter key. SESSION ONLY and not in the spec: a
 * credential handed to an agent passes through a model's context (ADR-0010).
 * Refusals are returned as `OperationRefused` so the action can say them.
 *
 * THE KEY CHECK IS AN HTTP CALL, SO IT RUNS BEFORE THE TRANSACTION, not inside
 * one: the same split as `connectSource` / `saveConnection`. Inside the write
 * Operation it held the exclusive SQLite unit (khipu-private#175), so every other request
 * waited on OpenRouter, and on Postgres it held a pooled connection with a
 * transaction open across the round trip. The Actor is checked first, so a
 * token cannot use the check to probe a key.
 */
export const connectOpenRouter = Object.assign(
  async (
    ctx: Ctx, input: { apiKey: string }, options: RunOptions = {},
  ): Promise<{ label: string }> => {
    if (!isFirstParty(ctx.actor)) {
      throw new PermissionDenied("connectOpenRouter can only be done from a signed-in session.");
    }
    assertMay(ctx, "connectOpenRouter", "khipu.ai.write");
    const key = input.apiKey.trim();
    if (!key) throw new OperationRefused("API key is required.");
    let info;
    try { info = await checkKey(key); } catch (e) {
      throw new OperationRefused(e instanceof Error ? e.message : String(e));
    }
    await saveOpenRouterKey(ctx, {
      apiKey: key, detail: `${info.label} · $${info.usage.toFixed(2)} used`,
    }, { dryRun: options.dryRun });
    return { label: info.label };
  },
  { operationName: "connectOpenRouter", permission: "khipu.ai.write" as const, kind: "write" as const, sessionOnly: true },
);

/* ------------------------------ the snapshots ------------------------------ */

/** Exactly what the analysis transmits, for the settings disclosure. See `lib/ai/advice.ts`. */
export const previewSnapshot = defineOperation({
  name: "previewSnapshot",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<{ snapshot: string }> => ({
    snapshot: await previewAdvicePrompt(ctx.scope),
  }),
});

/** The allocation table on its own, a subset of the above. */
export const previewPortfolioSnapshot = defineOperation({
  name: "previewPortfolioSnapshot",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<{ snapshot: string }> => ({
    snapshot: await portfolioSnapshot(ctx.scope),
  }),
});
