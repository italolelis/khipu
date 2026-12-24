/* ---------------------------------------------------------------------------
   OpenRouter client.

   Three choices worth stating, because they are what make this safe to rely on:

   1. STRUCTURED OUTPUTS, STRICT. Every task declares a JSON Schema with
      `strict: true` and `additionalProperties: false`. We never parse prose.
      A model that cannot honour the schema fails loudly instead of returning
      something that looks plausible and is wrong.

   2. EXPLICIT FALLBACK. The `models` array lets OpenRouter fail over to the
      next model on a 5xx or rate-limit, so one provider having a bad day does
      not break categorisation.

   3. COST IS RECORDED. Every call writes tokens and cost to `ai_calls`. An LLM
      feature whose spend you cannot see is one you will eventually resent.
--------------------------------------------------------------------------- */

const BASE = "https://openrouter.ai/api/v1";

export type ChatOpts<T> = {
  apiKey: string;
  /** First entry is preferred; the rest are fallbacks, in order. */
  models: string[];
  system: string;
  user: string;
  schema: { name: string; schema: Record<string, unknown> };
  temperature?: number;
  maxTokens?: number;
  /**
   * Let the model search the web before answering. OFF UNLESS ASKED.
   *
   * TWO HOPS, NOT ONE, AND THE CALLER HAS TO KNOW IT. Everything else here sends
   * a prompt to OpenRouter and stops there; this sends it onward to a search
   * backend OpenRouter chooses. Any screen that sets this owes the reader both
   * names — see the disclosure in `equity-news.ts`, which is written to be read
   * before the switch is flipped rather than after.
   *
   * IT IS A SEPARATE FLAG RATHER THAN A MODEL SUFFIX. OpenRouter also offers
   * `:online`, which would hide a network egress inside a model id in a config
   * table — a setting nobody would recognise as consent.
   */
  webSearch?: { maxResults: number };
  /**
   * One id for every call of a run, sent as the body's `session_id`. OpenRouter's
   * sticky routing sends calls that share it to the provider that already holds
   * the cache, so the second batch of a run reads the first batch's prefix
   * instead of paying for it again. Absent unless a run sets it.
   */
  sessionId?: string;
  /**
   * `system` is a stable prefix: mark its end with `cache_control`, so the
   * provider caches everything up to it and bills the per-call tail alone.
   * The marker goes on the SYSTEM message because that is where a rendered
   * prompt template puts its prefix (`./prompt-template.ts`); a call that does
   * not ask for it keeps the plain string content it always had.
   */
  cachePrefix?: boolean;
};

export type ChatResult<T> = {
  data: T;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  /** Prompt tokens the provider served from its cache. 0 when it reports none. */
  cachedTokens: number;
  /** Prompt tokens written to the cache by this call. 0 when it reports none. */
  cacheWriteTokens: number;
  generationId: string | null;
};

function headers(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    // Attribution — identifies the app on openrouter.ai. Harmless, and it makes
    // your usage dashboard readable instead of a wall of anonymous calls.
    "HTTP-Referer": "http://localhost:3000",
    "X-Title": "khipu",
  };
}

/** OpenRouter rejects a `models` array longer than 3. Enforce it here rather
 *  than trusting every caller and config value to remember. */
const MAX_FALLBACKS = 3;

export async function chatJson<T>(o: ChatOpts<T>): Promise<ChatResult<T>> {
  const models = o.models.filter(Boolean).slice(0, MAX_FALLBACKS);
  if (!models.length) throw new Error("No model configured for this task.");

  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: headers(o.apiKey),
    body: JSON.stringify({
      models,
      messages: [
        {
          role: "system",
          content: o.cachePrefix
            ? [{ type: "text", text: o.system, cache_control: { type: "ephemeral" } }]
            : o.system,
        },
        { role: "user", content: o.user },
      ],
      temperature: o.temperature ?? 0.1,
      max_tokens: o.maxTokens ?? 4000,
      response_format: {
        type: "json_schema",
        json_schema: { name: o.schema.name, strict: true, schema: o.schema.schema },
      },
      usage: { include: true },
      // Absent unless a run sets it, like `plugins` below.
      ...(o.sessionId ? { session_id: o.sessionId } : {}),
      // Absent unless asked for, so the request for every other task is byte for
      // byte what it was before this existed.
      ...(o.webSearch
        ? { plugins: [{ id: "web", max_results: o.webSearch.maxResults }] }
        : {}),
    }),
  });

  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      msg = JSON.parse(text).error?.message ?? msg;
    } catch { /* keep raw */ }
    throw new Error(`OpenRouter ${res.status}: ${msg}`);
  }

  const body = JSON.parse(text);
  const choice = body.choices?.[0];
  const content = choice?.message?.content;
  const limit = o.maxTokens ?? 4000;

  // Diagnose BEFORE complaining about missing content. A reasoning model can
  // spend the entire budget thinking and return finish_reason "length" with an
  // empty content string — reporting that as "returned no content" sends you
  // hunting for a connection problem when the fix is a bigger token budget.
  if (choice?.finish_reason === "length") {
    const reasoning = body.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    throw new Error(
      `Response hit the ${limit}-token limit` +
      (reasoning ? `, of which ${reasoning} went on internal reasoning` : "") +
      `${content ? " and was cut off mid-answer" : " before any answer was produced"}. ` +
      `Raise maxTokens for this task, or use a model that reasons less.`,
    );
  }
  if (choice?.message?.refusal) {
    throw new Error(`Model refused: ${String(choice.message.refusal).slice(0, 200)}`);
  }
  if (!content) {
    throw new Error(
      `OpenRouter returned no content (model ${body.model ?? "?"}, ` +
      `finish_reason ${choice?.finish_reason ?? "unknown"}, ` +
      `${body.usage?.completion_tokens ?? 0} completion tokens).`,
    );
  }

  let data: T;
  try {
    data = JSON.parse(content) as T;
  } catch {
    throw new Error(
      `Model returned malformed JSON despite a strict schema (finish_reason: ` +
      `${choice.finish_reason ?? "unknown"}): ${String(content).slice(0, 160)}…`,
    );
  }

  return {
    data,
    model: body.model ?? models[0]!,
    promptTokens: body.usage?.prompt_tokens ?? 0,
    completionTokens: body.usage?.completion_tokens ?? 0,
    costUsd: Number(body.usage?.cost ?? 0),
    // ONLY the documented token counts. OpenRouter's response also carries a
    // `cache_discount`, but nothing documents what it is a discount OF, and a
    // figure Khipu cannot explain is one it does not show: `cost` already is
    // what was billed.
    cachedTokens: Number(body.usage?.prompt_tokens_details?.cached_tokens ?? 0),
    cacheWriteTokens: Number(body.usage?.prompt_tokens_details?.cache_write_tokens ?? 0),
    generationId: body.id ?? null,
  };
}

export type ModelInfo = { id: string; name: string; promptPrice: number; contextLength: number };

/** Models that support strict structured outputs — the only ones usable here. */
export async function listModels(apiKey: string): Promise<ModelInfo[]> {
  const res = await fetch(`${BASE}/models`, { headers: headers(apiKey) });
  if (!res.ok) throw new Error(`OpenRouter ${res.status} listing models`);
  const body = await res.json();
  return (body.data ?? [])
    .filter((m: { supported_parameters?: string[] }) =>
      m.supported_parameters?.includes("structured_outputs"))
    .map((m: { id: string; name: string; pricing?: { prompt?: string }; context_length?: number }) => ({
      id: m.id,
      name: m.name,
      promptPrice: Number(m.pricing?.prompt ?? 0) * 1_000_000,
      contextLength: m.context_length ?? 0,
    }))
    .sort((a: ModelInfo, b: ModelInfo) => a.id.localeCompare(b.id));
}

export async function checkKey(apiKey: string): Promise<{ label: string; usage: number; limit: number | null }> {
  const res = await fetch(`${BASE}/key`, { headers: headers(apiKey) });
  if (!res.ok) throw new Error(res.status === 401 ? "Key rejected." : `OpenRouter ${res.status}`);
  const d = (await res.json()).data ?? {};
  return { label: d.label ?? "key", usage: Number(d.usage ?? 0), limit: d.limit ?? null };
}

/* -------------------------------------------------------------------------
   Model defaults, chosen from live OpenRouter pricing (checked 2026-07-25).

   THE HEADLINE FINDING: cost is not the binding constraint here. At realistic
   token counts, a monthly run of every task costs between $0.02/yr on the
   cheapest model and $1.08/yr on the most expensive. One dollar a year
   separates the floor from the ceiling.

   So "most cost-efficient" is the wrong target. Optimise for accuracy:
     - a wrong categorisation rule silently mis-buckets money, and you only
       find out when a trend looks strange months later
     - one bad piece of advice costs more than the entire annual model spend

   Each task therefore picks the best model whose price is still negligible,
   with cheaper fallbacks purely for availability, not for savings.
------------------------------------------------------------------------- */
export const DEFAULT_MODELS = {
  /**
   * Pattern recognition over short merchant strings, often not in English. Not a reasoning
   * task. Gemini Flash leads on multilingual short-string work and has the
   * context headroom for the whole merchant list in one call.
   * ~$0.008/run · ~$0.10/yr
   */
  categorise: [
    "google/gemini-2.5-flash",
    "openai/gpt-5-mini",
    "google/gemini-2.5-flash-lite",
  ],

  /**
   * Genuine financial reasoning in a specific tax jurisdiction, where being subtly
   * wrong is expensive. Take the strongest model available; $1/yr is noise.
   * ~$0.085/run · ~$1.02/yr
   *
   * THIS LANE DOES THE PORTFOLIO REVIEW TOO. There was a third lane for it,
   * on the argument that interpreting a finished allocation table wants
   * long-context comprehension more than raw reasoning. The review folded into
   * the advice call, so one call cannot pick two lanes — and of the two, this
   * is the one whose models were chosen for being wrong expensively. The
   * combined prompt is longer; every model here has the context for it.
   */
  advise: [
    "anthropic/claude-opus-4.5",
    "anthropic/claude-sonnet-4.5",
    "google/gemini-2.5-pro",
  ],

};
