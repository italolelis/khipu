import { chatJson } from "./client";
import { getAiConfig, recordCall } from "./config";
import type { Scope } from "@/lib/scope";
import {
  NEWS_MAX_RESULTS, NEWS_SCHEMA, NEWS_SYSTEM, newsFrom, newsPrompt,
} from "@/lib/equity-news";
import { recordNewsCheck, type NewsFinding } from "@/lib/equity-records";

/* ---------------------------------------------------------------------------
   Ask what happened to a company, and record that the asking happened.

   ONLY THE NAME GOES. `newsPrompt` builds the whole user message out of one
   string, so there is no path by which a grant, a unit count or a strike reaches
   the provider — and that is asserted rather than intended: `equity-privacy.test.ts`
   greps this file for the line that builds the user message.

   THE RESULT IS WRITTEN EVEN WHEN IT IS EMPTY. A check that found nothing is a
   fact about today and the screen needs it: without the dated write, "nothing was
   announced" and "you have never looked" render identically, and the quiet one
   reads as an all-clear. `recordNewsCheck` is what makes them different.

   VALIDATED BEFORE IT IS STORED, not after. `newsFrom` drops anything without a
   real link, a placeable date or a sentence, so nothing uncheckable reaches the
   database — and there is no share count to drop, because the schema never
   offered the model one.
--------------------------------------------------------------------------- */

export type NewsResult = {
  findings: NewsFinding[];
  /** Which model answered, so the reader knows who searched for them. */
  model: string;
  /** The day the check ran, which is what the screen stamps it with. */
  checkedAt: string;
};

export async function checkFinancingNews(
  scope: Scope, apiKey: string, employer: { id: number; name: string }, asOf: string,
): Promise<NewsResult> {
  // wip/147-ai-goals: `getAiConfig` and `recordCall` are async now, off the port.
  const r = await chatJson<unknown>({
    apiKey,
    models: (await getAiConfig(scope)).categoriseModels,
    system: NEWS_SYSTEM,
    user: newsPrompt(employer.name),
    schema: NEWS_SCHEMA as unknown as { name: string; schema: Record<string, unknown> },
    temperature: 0,
    webSearch: { maxResults: NEWS_MAX_RESULTS },
  });

  await recordCall(scope, "financing-news", r, 1);

  const findings = newsFrom(r.data, asOf);
  await recordNewsCheck(scope, employer.id, findings, asOf);
  return { findings, model: r.model, checkedAt: asOf };
}
