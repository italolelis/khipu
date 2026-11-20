"use client";
import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Assist } from "@/components/ui/assist";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { callAction } from "@/lib/call-action";
import { Money, WithAmounts } from "@/components/ui/money";
import { acceptGoalSuggestion, requestGoalSuggestions } from "@/app/goals/actions";
import type { GoalSuggestionsPanel } from "@/services/goal-suggestions";
import { RISK_LABEL, SPLIT_NOTE } from "@/lib/goals/idle-plan";
import { KIND_TITLE, type NotApplicable } from "@/lib/goals/ladder";
import { EMERGENCY_FIRST_REASON, type GoalProposal } from "@/lib/goals/proposals";

/* ---------------------------------------------------------------------------
   Asking a model which Goals to take up first (khipu-private#289, ADR-0013).

   THE PROMISE IS THE FEATURE. It says, before the press, that a model is called,
   that this costs money and that nothing is created by pressing it. A Goal exists
   only after a click on ONE proposal, through `acceptGoalSuggestion`, which
   creates it from the candidate AS KHIPU COMPUTES IT NOW (the proposal on screen
   may be hours old) with no funding source — so a new Goal's progress is
   withheld with the reason every unfunded Goal already carries, rather than
   being invented here.

   EVERY FIGURE ON A PROPOSAL IS THE LADDER'S, copied by the validator. The model
   supplied only the reason, and this component shows the basis beside the figure
   so the reader can check where it came from.

   DISMISS IS NOT PERSISTED, deliberately. It hides a row for this view and nothing
   else: a stored "dismissed" would be a second state about a set that is replaced
   whole on the next ask, and asking again is how a reader gets a new set. An
   accepted proposal needs no marker either: once the Goal exists the ladder stops
   offering it, the set goes stale, and the row is filtered here by name until
   then.

   EVERY STATE IS A SENTENCE. No key, AI off, nothing to propose, a refused set,
   a stale set, an exhausted set and a failed job each say what they are; none
   is an empty box.

   THE POLL IS A ROUTE HANDLER (`/internal/jobs/<id>`), never an action, and its
   timer is armed outside any state updater (AGENTS.md § Performance).
--------------------------------------------------------------------------- */

const POLL_MS = 1500;
const POLL_LIMIT = 80;

type Shown = {
  proposals: GoalProposal[]; dropped: string[]; rejected: string | null; notApplicable: NotApplicable[];
  model: string; costUsd: number; stale: boolean;
};

export function SuggestGoals({ panel, existingNames, onDone }: {
  panel: GoalSuggestionsPanel;
  /** Names of the Goals that exist, so an accepted proposal leaves the list on refresh. */
  existingNames: string[];
  onDone: (message: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<Shown | null>(panel.suggestions
    ? { ...panel.suggestions, rejected: null } : null);
  const gone = useRef(false);
  // Reset on mount: StrictMode's dev remount runs the cleanup first, and a flag
  // left `true` stopped the poll from ever clearing its spinner.
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);

  /* EVERY EXIT CLEARS `pending`, including a throw. The first version awaited the
     action bare, so when the action's reply failed — the page it re-renders could
     not be read — the promise rejected past every branch below and the spinner
     stayed on for ever over a job that had already finished. `callAction` turns
     that rejection into a sentence; the `finally` covers the poll's own fetch. */
  const run = async () => {
    setError(null);
    setPending(true);
    try {
      const out = await callAction(() => requestGoalSuggestions());
      if (out.kind !== "done") { setError(out.message); return; }
      const started = out.value;
      if (!started.ok) { setError(started.message); return; }
      for (let tries = 0; tries < POLL_LIMIT; tries++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (gone.current) return;
        const res = await fetch(`/internal/jobs/${started.jobId}`, { cache: "no-store" });
        if (!res.ok) break;
        const { job, result } = await res.json() as {
          job: { status: string; message: string | null };
          result: (Omit<Shown, "stale"> & { currency: string }) | null;
        };
        if (job.status === "running") continue;
        if (job.status === "done" && result) {
          setShown({ ...result, stale: false });
          setDismissed(new Set());
        } else {
          setError(job.message ?? "The suggestion did not finish.");
        }
        return;
      }
      setError("This is taking longer than expected. It keeps running; ask again in a minute.");
    } catch {
      setError("Could not read the suggestion's progress. It may have finished; reload the page to see it.");
    } finally {
      if (!gone.current) setPending(false);
    }
  };

  const accept = async (p: GoalProposal) => {
    setError(null);
    setBusyId(p.id);
    const out = await callAction(() => acceptGoalSuggestion(p.id));
    setBusyId(null);
    if (out.kind !== "done") { setError(out.message); return; }
    if (!out.value.ok) { setError(out.value.message); return; }
    setDismissed((d) => new Set(d).add(p.id));
    onDone(`${out.value.message} It has no funding source yet, so its progress is withheld until you link an account.`);
  };

  const dismiss = (id: string) => setDismissed((d) => new Set(d).add(id));

  const have = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const open = shown?.proposals.filter((p) => !dismissed.has(p.id) && (p.kind === "emergency" ? !panel.emergencyTakenUp : !have.has(p.name.trim().toLowerCase()))) ?? [];
  /* Dismissing or accepting the emergency row does NOT unlock the others: the lock
     is "the set carries an emergency proposal", not "one is still on screen", and
     the Operation holds the same line against the current ladder. */
  const locked = !panel.emergencyTakenUp && (shown?.proposals.some((p) => p.kind === "emergency") ?? false);
  const canAsk = !panel.unavailable;

  return (
    /* EACH PROPOSAL IS A `data-record`: its length is the model's and the reader's
       data, and the word budget does not count records. The panel's own words (the
       promise, a state, a stale mark) stay short. */
    <Assist
      title="Which goals to take up first"
      promise={
        "Sends a model the goals Khipu could suggest, with amounts, dates and reasons, and why other "
        + "kinds do not fit. It also sends your dependants, risk tolerance, investing years and the "
        + "summary shown in Settings. Debt and bill names stay out. It costs a little money. Nothing "
        + "is created until you accept a goal."
      }
      connected={panel.connected}
      action={canAsk ? { label: shown ? "Ask again" : "Suggest", onClick: run, pending } : undefined}
      badges={shown && <>
        <Badge variant="outline">{shown.model} · <span data-privacy-exempt="ai-spend">${shown.costUsd.toFixed(4)}</span></Badge>
        {shown.stale && !shown.rejected && <Badge variant="outline">stale</Badge>}
      </>}
    >
      {panel.unavailable && (
        <p className="text-[12px] text-muted-foreground">{panel.unavailable}</p>
      )}

      {error && <p className="text-[12px] text-destructive">{error}</p>}

      {shown?.rejected && (
        <p className="text-[12px] text-[var(--chart-4)]">{shown.rejected}</p>
      )}

      {shown && !shown.rejected && shown.stale && (
        <p className="text-[12px] text-[var(--chart-4)]">
          Stale: your figures have moved since these were suggested. Ask again before accepting one.
        </p>
      )}

      {shown && !shown.rejected && open.length === 0 && (
        <p className="text-[12px] text-muted-foreground">
          {shown.proposals.length === 0
            ? "The model proposed nothing Khipu could check against its own figures."
            : "Every suggestion has been accepted or dismissed. Ask again for a new set."}
        </p>
      )}

      {open.length > 0 && (
        <ul className="flex flex-col gap-2">
          {open.map((p) => (
            <li key={p.id} data-record className="flex flex-col gap-1.5 rounded-lg bg-background px-3.5 py-3">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[13px] font-semibold">{KIND_TITLE[p.kind]}</span>
                <span className="text-[13px] tnum"><Money n={p.target} currency={p.currency} /></span>
                {p.by && <span className="text-[12px] text-muted-foreground">by <Dt iso={p.by} /></span>}
              </div>
              <p className="text-[12px] leading-relaxed"><WithAmounts text={p.reason} /></p>
              <ul className="flex flex-col gap-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                {p.basis.map((b) => <li key={b}><WithAmounts text={b} /></li>)}
              </ul>
              {p.plan && (
                <div className="flex flex-col gap-1">
                  <p className="text-[12px] leading-relaxed"><WithAmounts text={p.plan.summary} /></p>
                  {p.plan.concentration.map((c) => (
                    <p key={c} className="text-[11.5px] leading-relaxed text-muted-foreground"><WithAmounts text={c} /></p>
                  ))}
                  {/* FOLDED: the split's reasoning and the holdings it read. The summary above says
                      what to do; this says how it was worked out, for the reader who checks. */}
                  <details className="text-[11.5px] text-muted-foreground">
                    <summary className="cursor-pointer">How this is worked out</summary>
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {p.plan.split.map((s) => (
                        <li key={s.cls}>{s.percent}% {s.cls === "cash" ? "kept as cash" : `in ${s.cls}`}: <Money n={s.amount} currency={p.currency} /></li>
                      ))}
                      {p.plan.holdings.map((h) => (
                        <li key={`${h.cls}-${h.name}-${h.at ?? ""}`}>
                          You hold {h.name}{h.at ? ` at ${h.at}` : ""}: <Money n={h.marketValue} currency={p.currency} /> at today&apos;s prices ({h.cls}).
                        </li>
                      ))}
                      {p.plan.unpriced > 0 && (
                        <li>
                          {p.plan.unpriced === 1 ? "One fund you hold has" : `${p.plan.unpriced} funds you hold have`} no price yet, so
                          {p.plan.unpriced === 1 ? " it is" : " they are"} not listed.
                        </li>
                      )}
                      <li>Split to match the risk tolerance in your Profile ({RISK_LABEL[p.plan.risk] ?? p.plan.risk}). {SPLIT_NOTE}</li>
                    </ul>
                  </details>
                </div>
              )}
              {p.exampleFunds && p.exampleFunds.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  <p className="text-[11.5px] font-medium">Examples to consider — not a recommendation</p>
                  <ul className="flex flex-col gap-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                    {p.exampleFunds.map((f) => (
                      <li key={f.id}>{f.name} ({f.isin}): {f.why}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm" disabled={busyId !== null || shown?.stale || (locked && p.kind !== "emergency")}
                  onClick={() => accept(p)}
                >
                  <Check className="size-3.5" /> {busyId === p.id ? "Adding…" : "Add this goal"}
                </Button>
                <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => dismiss(p.id)}>
                  Dismiss
                </Button>
                {locked && p.kind !== "emergency" && (
                  <span className="self-center text-[11.5px] text-muted-foreground">{EMERGENCY_FIRST_REASON}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* FOLDED: these are reasons, not figures, and a long list would push the page past
          the word budget above the fold. The count says there is something to open. */}
      {shown && !shown.rejected && (shown.notApplicable ?? []).length > 0 && (
        <details className="text-[11px] text-muted-foreground">
          <summary className="cursor-pointer">Why some aren&apos;t suggested ({shown.notApplicable.length})</summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            {shown.notApplicable.map((n) => <li key={`${n.kind}-${n.reason}`}><span className="font-medium">{KIND_TITLE[n.kind]}</span> — {n.reason}</li>)}
          </ul>
        </details>
      )}

      {shown && shown.dropped.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
          {shown.dropped.map((d) => <li key={d}>Left out: {d}</li>)}
        </ul>
      )}
    </Assist>
  );
}
