"use client";
import { useState } from "react";
import { Check, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Assist } from "@/components/ui/assist";
import { Money, WithAmounts } from "@/components/ui/money";
import { bareHost, type CheckedValuation } from "@/lib/ai/validate";
import { researchPropertyValue, saveResearchedValuation } from "@/app/property/actions";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   Asking what this property is worth, and refusing to let the answer count.

   THE PROMISE IS THE FEATURE. A model asked what a specific flat is worth will
   produce a number shaped exactly like an answer whether or not it found
   anything, and that number goes into a reader's idea of what they are worth. So
   the button says what it sends and what it saves BEFORE it is pressed, and what
   it saves is a model estimate — shown, attributed, and kept out of net worth by
   two gates that this path does not touch.

   THE ADDRESS IS ITS OWN DECISION. Asking what a flat is worth and disclosing
   where you live are two things. Conflating them would mean a reader who wants
   the first has to accept the second, so it is a tick box, off by default, and
   the promise names it rather than burying it.

   THE LINK'S TEXT IS ITS BARE HOST, and that is a security decision rather than a
   stylistic one. `validateTerms` can prove a subscription's link is on the
   provider's own domain because the reader recorded that domain. A flat has no
   such domain — any portal, registry or newspaper could legitimately be the
   source — so there is nothing to check against. The compensating rule is that
   the reader SEES where they are being sent: "www.example.de" invites a
   judgement, "Read the valuation" invites a click.

   PER SQUARE METRE IS DIVISION DONE HERE. The model is told not to compute one
   and nothing reads one if it does — it is two numbers already on the screen.
--------------------------------------------------------------------------- */

const POLL_MS = 1500;
const POLL_LIMIT = 80;

type Result = { found: CheckedValuation | null; model: string; costUsd: number; note: string };

export function ValuationAssist({
  propertyId, currency, areaSqm, connected, onDone,
}: {
  propertyId: number;
  currency: string;
  areaSqm: number | null;
  connected: boolean;
  onDone: (message: string) => void;
}) {
  // Plain flag, not a transition — `onDone` refreshes. See SubscriptionDialog.
  const [pending, setPending] = useState(false);
  const [sendAddress, setSendAddress] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const run = async () => {
    setError(null);
    setSaved(false);
    setPending(true);
    const started = await researchPropertyValue(propertyId, sendAddress);
    if (!started.ok) { setPending(false); setError(started.message); setResult(null); return; }
    /* A JOB, POLLED THROUGH A ROUTE HANDLER (never an action: its reply would
       re-render this page every tick). Bounded, so a job that never reports
       ends in a sentence rather than a spinner. */
    for (let tries = 0; tries < POLL_LIMIT; tries++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const res = await fetch(`/internal/jobs/${started.jobId}`, { cache: "no-store" });
      if (!res.ok) break;
      const { job, result: out } = await res.json() as {
        job: { status: string; message: string | null }; result: (Omit<Result, "found"> & { found?: Partial<CheckedValuation> }) | null;
      };
      if (job.status === "running") continue;
      setPending(false);
      if (job.status === "done" && out) {
        /* The stored result omits what the model did not give; the panel reads nulls. */
        setResult({
          ...out,
          found: out.found
            ? { low: null, high: null, asOf: null, url: null, dropped: [], ...out.found } as CheckedValuation
            : null,
        });
        return;
      }
      setError(job.message ?? "The lookup did not finish.");
      setResult(null);
      return;
    }
    setPending(false);
    setError("The lookup is taking longer than expected. It keeps running; ask again in a minute.");
  };

  const accept = async () => {
    if (!result?.found) return;
    setPending(true);
    const r = await saveResearchedValuation(propertyId, result.found);
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    setSaved(true);
    onDone(r.message);
  };

  const found = result?.found ?? null;
  const host = found?.url ? bareHost(found.url) : null;

  return (
    <Assist
      title="What might this be worth now?"
      connected={connected}
      promise={
        "Sends what kind of property this is, its size, its region and country, and the estimates "
        + "already recorded — your address only if you tick the box below. Saves the answer as a "
        + "MODEL ESTIMATE, which is shown with its source and can never become an asset value."
      }
      action={{ label: result ? "Ask again" : "Research", onClick: run, pending }}
      badges={result && (
        /* WHAT THE MODEL CALL COST, the app's API bill and not the reader's
            money — the named exemption (lib/privacy-exempt.ts). */
        <Badge variant="outline" data-privacy-exempt="ai-spend">{result.model} · ${result.costUsd.toFixed(4)}</Badge>
      )}
    >
      <label className="flex w-fit cursor-pointer items-center gap-2 text-[12px]">
        <input
          type="checkbox"
          checked={sendAddress}
          onChange={(e) => setSendAddress(e.target.checked)}
          className="size-3.5 cursor-pointer accent-[var(--brand)]"
        />
        Send the address too — a street gets a better answer than a district
      </label>

      {error && <p className="text-[12px] text-destructive">{error}</p>}

      {result && !found && (
        <p className="text-[12px] text-muted-foreground">{result.note}</p>
      )}

      {found && (
        <div className="flex flex-col gap-2 rounded-lg bg-surface-2 px-3.5 py-3">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[19px] leading-none font-semibold tracking-tight tnum">
              <Money n={found.value!} currency={currency} />
            </span>
            {found.low !== null && found.high !== null && (
              <span className="text-[12px] tnum text-muted-foreground">
                <Money n={found.low} currency={currency} /> to <Money n={found.high} currency={currency} />
              </span>
            )}
            <span className={cn(
              "ml-auto text-[11px]",
              found.confidence === "high" ? "text-[var(--pos)]"
                : found.confidence === "low" ? "text-[var(--chart-4)]" : "text-muted-foreground",
            )}>
              {found.confidence === "high" ? "found published evidence"
                : found.confidence === "low" ? "uncertain" : "likely"}
            </span>
          </div>

          {areaSqm ? (
            <p className="text-[11.5px] tnum text-muted-foreground">
              <Money n={Math.round(found.value! / areaSqm)} currency={currency} /> per m² over {areaSqm} m²
            </p>
          ) : null}

          {/* The source. An estimate with no stated basis is a rumour. */}
          <p className="text-[11.5px] leading-relaxed text-muted-foreground"><WithAmounts text={found.basis} /></p>
          {found.asOf && (
            <p className="text-[11.5px] text-muted-foreground">Describes <Dt iso={found.asOf} />.</p>
          )}

          {host && (
            <a
              href={found.url!} target="_blank" rel="noreferrer noopener"
              className="flex w-fit items-center gap-1.5 text-[11.5px] text-[var(--brand)] underline underline-offset-2"
            >
              <ExternalLink className="size-3" />
              {/* The bare host, deliberately. See the header. */}
              {host}
            </a>
          )}

          {found.dropped.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-[11px] text-[var(--chart-4)]">
              {found.dropped.map((d) => <li key={d}>Not used: {d}.</li>)}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {saved ? (
              <span className="flex items-center gap-1.5 text-[12px] text-[var(--pos)]">
                <Check className="size-3.5" /> Saved as a model estimate
              </span>
            ) : (
              <Button size="sm" disabled={pending} onClick={accept}>
                Record this estimate
              </Button>
            )}
            <span className="text-[11px] text-muted-foreground">
              Recorded as a model estimate. The property stays at cost.
            </span>
          </div>
        </div>
      )}
    </Assist>
  );
}
