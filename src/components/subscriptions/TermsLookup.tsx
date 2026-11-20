"use client";
import { useState } from "react";
import { Check, ExternalLink, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { WithAmounts } from "@/components/ui/money";
import { applyTerms, lookUpTerms } from "@/app/subscriptions/actions";
import type { CheckedTerms } from "@/lib/ai/validate";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Ask the assistant what the contract says, then decide whether to believe it.

   THE ALTERNATIVE THIS REPLACES was eight form fields per subscription, which is
   a form nobody fills in — so the deadline feature would have existed and stayed
   empty. A notice period is a published fact on a company's own terms page, so it
   is a reasonable thing to go and read.

   WHAT IS SHOWN IS AS IMPORTANT AS WHAT IS FOUND. Three things always appear:

     WHAT IT READ, with the page, so the reader can check it in one click. A
     notice period with no stated source is a rumour.

     WHAT WAS THROWN AWAY. The checks drop an implausible notice period and,
     crucially, any cancellation link that is not on the provider's own domain —
     see `validateTerms`. Saying which fields were discarded is what stops
     "nothing was found" from being indistinguishable from "nothing was offered".

     THAT IT IS UNCONFIRMED. Applying marks the row as assistant-sourced, and the
     deadline says so wherever it appears until a human has checked it against the
     contract. Terms differ by country and by tariff, which are exactly the two
     things a search is worst at telling apart.
--------------------------------------------------------------------------- */

type Found = CheckedTerms & { id: number; name: string };

const describe = (t: Found): string => {
  const parts: string[] = [];
  if (t.noticeDays !== null) {
    parts.push(t.noticeDays === 0 ? "cancel any time" : `${t.noticeDays} days' notice`);
  }
  if (t.minTermMonths !== null) parts.push(`${t.minTermMonths}-month minimum term`);
  if (t.cancelAtTermOnly) parts.push("only at the end of a term");
  return parts.join(" · ") || "no terms";
};

export function TermsLookup({
  ids, label = "Look up terms", onDone,
}: {
  ids: number[];
  label?: string;
  onDone: (message: string) => void;
}) {
  // Plain flag, not a transition — `onDone` refreshes. See SubscriptionDialog.
  const [pending, setPending] = useState(false);
  const [found, setFound] = useState<Found[] | null>(null);
  const [meta, setMeta] = useState<{ model: string; costUsd: number; note: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<Set<number>>(new Set());

  const run = async () => {
    setError(null);
    setPending(true);
    const r = await lookUpTerms(ids);
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    setFound(r.found);
    setMeta({ model: r.model, costUsd: r.costUsd, note: r.note });
  };

  const accept = async (t: Found) => {
    setPending(true);
    const r = await applyTerms(t.id, t);
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    setApplied((prev) => new Set(prev).add(t.id));
    onDone(r.message);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={pending} onClick={run}>
          {pending
            ? <Loader2 className="size-3.5 animate-spin" />
            : <Sparkles className="size-3.5" />}
          {pending ? "Looking…" : found ? "Look again" : label}
        </Button>
        {!found && !error && (
          <span className="text-[11.5px] text-muted-foreground">
            Searches the provider&rsquo;s published terms. Only the name is sent.
          </span>
        )}
      </div>

      {error && <p className="text-[12px] text-destructive">{error}</p>}

      {found && !found.length && meta && (
        <Callout><WithAmounts text={meta.note} /></Callout>
      )}

      {found?.map((t) => (
        <div key={t.id} className="flex flex-col gap-2 rounded-lg bg-surface-2 px-3.5 py-3">
          <div className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
            <span className="font-medium">{t.name}</span>
            <span className="tnum">{describe(t)}</span>
            <span className={cn(
              "ml-auto text-[11px]",
              t.confidence === "high" ? "text-[var(--pos)]"
                : t.confidence === "low" ? "text-[var(--chart-4)]" : "text-muted-foreground",
            )}>
              {t.confidence === "high" ? "found in their terms"
                : t.confidence === "low" ? "uncertain" : "likely"}
            </span>
          </div>

          {/* The source. A notice period with no stated basis is a rumour. */}
          <p className="text-[11.5px] leading-relaxed text-muted-foreground"><WithAmounts text={t.basis} /></p>

          {t.cancelUrl && (
            <a
              href={t.cancelUrl} target="_blank" rel="noreferrer noopener"
              className="flex w-fit items-center gap-1.5 text-[11.5px] text-[var(--brand)] underline underline-offset-2"
            >
              <ExternalLink className="size-3" /> Their cancellation page
            </a>
          )}

          {/* What the checks removed, and why. Silence here would make a
              suppressed field look like a field that was never found. */}
          {t.dropped.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-[11px] text-[var(--chart-4)]">
              {t.dropped.map((d) => <li key={d}>Not used: <WithAmounts text={d} />.</li>)}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {applied.has(t.id) ? (
              <span className="flex items-center gap-1.5 text-[12px] text-[var(--pos)]">
                <Check className="size-3.5" /> Applied, unconfirmed
              </span>
            ) : (
              <Button size="sm" disabled={pending} onClick={() => accept(t)}>
                Use these terms
              </Button>
            )}
            <span className="text-[11px] text-muted-foreground">
              Terms differ by country and tariff — check anything you plan around.
            </span>
          </div>
        </div>
      ))}

      {/* WHICH MODEL, AND WHAT IT COST. Both, always — docs/concepts/design.md calls this
          provenance "not optional in this app", and the cost is the half a
          reader needs to decide whether to press the button again. It was
          missing here while the model was shown, which reads as though the
          answer were free. */}
      {found && found.length > 0 && meta && (
        <p className="text-[11px] text-muted-foreground">
          <WithAmounts text={`${meta.note} · ${meta.model} · `} />
          <span data-privacy-exempt="ai-spend">${meta.costUsd.toFixed(4)}</span>
        </p>
      )}
    </div>
  );
}
