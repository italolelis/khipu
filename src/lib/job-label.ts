import { institutionLabel } from "@/lib/sources/registry";
import type { Job } from "@/lib/jobs";

/* ---------------------------------------------------------------------------
   What a background job is called in the sync feed, and which runs it keeps.

   SERVER-SIDE, BECAUSE THE NAME LIVES IN THE REGISTRY. The feed is a client
   component and the registry imports every adapter — node's crypto among
   them — so the label is attached where the list is served, by `/internal/jobs`.

   THE FEED PRINTED THE RAW ID. "trading212" and "prices" are keys, and
   "prices" answered nothing a reader would ask: prices of what, from where?
--------------------------------------------------------------------------- */

export type JobLabel = { label: string; about?: string };

export function describeJob(job: Pick<Job, "kind" | "target">): JobLabel {
  if (job.kind === "prices") {
    return {
      label: "Market prices",
      /* The three providers `lib/prices` actually calls, named, because a
         price with no source is a figure the reader cannot check. */
      about: "Shares and funds from Yahoo Finance, coins from Binance, exchange rates from the ECB",
    };
  }
  if (job.kind === "property-valuation") {
    return { label: "Property valuation lookup", about: "A model searches for published evidence of what the property is worth; nothing is saved" };
  }
  /* THE AI JOBS (khipu-private#250): the feed names what was asked, never the kind. The
     rule, category and structure suggestions and the held sort went with #178; a row of
     one left in the feed keeps its name rather than printing the raw kind. */
  const AI_LABELS: Record<string, string> = {
    "ai-rules": "Rule suggestions", "ai-categories": "Category suggestions", "ai-structure": "Structure suggestions", "ai-goals": "Goal suggestions",
    "ai-budgets": "Budget plan", "ai-sort": "Rules held for review",
  };
  if (AI_LABELS[job.kind]) {
    return { label: AI_LABELS[job.kind]!, about: "Merchant names only go to the model; nothing is written until you accept" };
  }
  /* EMPLOYER EQUITY (khipu-private#256). It names where the company's name goes. */
  const EQUITY_LABELS: Record<string, { label: string; about: string }> = {
    "equity-news": { label: "Financing news", about: "The company's name goes to the model and its search backend" },
  };
  if (EQUITY_LABELS[job.kind]) return EQUITY_LABELS[job.kind]!;
  /* `institutionLabel`, so a bank read through the Aggregator is named from its key
     rather than printed as `enablebanking:DE:…` (#82). */
  if (job.kind === "sync" && job.target) return { label: institutionLabel(job.target) };
  return { label: job.target ?? job.kind };
}

/**
 * The latest run of each job, plus anything still running.
 *
 * A FEED, NOT A LOG. One source syncing four times was four identical rows
 * repeating the same standing warning, and the only row worth reading was the
 * newest. Older runs are what "Clear finished" was for; they now never crowd
 * out the current state in the first place.
 */
export function latestPerTarget<J extends Pick<Job, "kind" | "target" | "status" | "startedAt">>(jobs: J[]): J[] {
  const seen = new Set<string>();
  return [...jobs]
    .sort((a, b) => b.startedAt - a.startedAt)
    .filter((j) => {
      if (j.status === "running") return true;
      const key = `${j.kind}:${j.target ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
