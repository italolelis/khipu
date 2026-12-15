"use client";
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { ArrowRight, Check, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startSyncAll } from "@/app/sources/actions";
import { callAction } from "@/lib/call-action";
import { JOBS_FINISHED, notifyJobsChanged } from "@/lib/job-events";
import { Section } from "@/components/ui/section";
import { Info } from "@/components/ui/info";
import { cn } from "@/lib/utils";
import type { Onboarding } from "@/lib/onboarding";

/* ---------------------------------------------------------------------------
   The first screen, when there is nothing on it yet.

   TWO SHAPES, because the same list has two jobs. With no data at all this is
   the only thing on the page and should say plainly what the app is and what
   to do first — there is no dashboard to compete with, and a first-time reader
   staring at four zeroes has no way in. Once transactions exist it becomes a
   quiet strip above the real figures, because by then the numbers are the
   point and a checklist that keeps shouting after it has been useful is just
   in the way.

   IT DISAPPEARS BY BEING FINISHED, never by being dismissed. There is no
   "don't show me this again", because there is no stored state to hang one
   from — every step is derived from the data. That also means it comes BACK if
   the data goes, which is right: the work genuinely needs doing again.

   The optional step is marked optional. A checklist that treats budgeting as
   mandatory is one that leaves a permanent unfinished mark on the screen of
   everyone who has decided not to budget.
--------------------------------------------------------------------------- */

export function GettingStarted({
  state, onNavigate,
}: {
  state: Onboarding;
  /** Dashboard tabs are client state, not routes, so they cannot be links. */
  onNavigate?: (tab: string) => void;
}) {
  const [syncing, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  /* THE BUTTON DOES THE THING. Someone with sources already connected was told
     to "connect or import" and handed a link to the settings page they had
     just come from — the actual next move was a Sync button in the toolbar
     they had no reason to look at. */
  const sync = () => start(async () => {
    setResult(null);
    const r = await callAction(startSyncAll);
    setResult(r.kind === "done" ? r.value.message : r.message);
    setStarted(r.kind === "done" && r.value.ok);
    notifyJobsChanged();
  });

  /* "Syncing 3 sources…" is the reply from when they STARTED, and stayed on screen
     after every one had finished. This button syncs everything, so it is taken back
     when everything has stopped, which is exactly what `JOBS_FINISHED` says. */
  useEffect(() => {
    if (!started) return;
    const clear = () => { setResult(null); setStarted(false); };
    window.addEventListener(JOBS_FINISHED, clear);
    return () => window.removeEventListener(JOBS_FINISHED, clear);
  }, [started]);

  if (state.done === state.total) return null;

  /* THE FIRST UNDONE STEP THAT CAN ACTUALLY BE ACTED ON, which is not the same as
     the first undone step. Only one step gets a button — four equally weighted
     calls to action is the same as none — and handing it to a step with nothing
     behind it spends the affordance on nothing AND withholds it from the step
     below that does have somewhere to go.

     THE ORDER IS STILL THE DEPENDENCY ORDER and this does not reorder it: the
     checklist reads the same, every step keeps its own done-ness, and all that
     moves is which one carries the button. For the reader this bug was found on —
     accounts but no connection — that is `fetch` losing it to `import`, which is
     the move they can actually make. */
  const actionable = (x: Onboarding["steps"][number]) =>
    x.action !== undefined || x.tab !== undefined || x.href !== undefined;
  const next = state.steps.find((x) => !x.done && actionable(x));

  if (!state.empty) {
    /* The compact form. One line, the next thing, and how far along you are —
       everything else on this page is now more important than this. */
    return (
      <div data-slot="setup"><Section
        title={`Getting set up (${state.done} of ${state.total} done)`}
        collapsible defaultOpen={false}
        actions={next
          ? <StepAction step={next} onNavigate={onNavigate} onSync={sync} syncing={syncing} small />
          : undefined}
      >
        <ul className="flex flex-col gap-2.5">
          {state.steps.map((step) => <Row key={step.id} step={step} onNavigate={onNavigate} />)}
        </ul>
      </Section></div>
    );
  }

  return (
    <section data-slot="setup" className="flex flex-col gap-5 rounded-2xl border border-border px-6 py-7">
      <div className="flex flex-col gap-1.5">
        {/* AN `h2`, AND DELIBERATELY NOT AN `h1`. The empty overview had no
            heading at all until the route was given a hero, and the tempting fix
            was to promote this line. Wrong level: `Hero` renders the page's `h1`
            from its label, so promoting this one would put two on the screen and
            break the same contract the hero was added to satisfy. */}
        <h2 className="text-[22px] font-semibold tracking-tight">Nothing here yet</h2>
        <p className="max-w-xl text-[13px] leading-relaxed text-muted-foreground">
          Khipu works out your net worth, where the money goes and what to do about it — all
          from your own transactions, held on this machine. It needs those transactions first.
        </p>
      </div>

      {/* THE PROGRESS, as a bar as well as the hero's count: read from the same
          derived steps, so it is the same fact twice and cannot disagree. Leaving
          and coming back redraws it from the data, because nothing else holds it. */}
      <div
        role="progressbar" aria-label="Setup progress"
        aria-valuemin={0} aria-valuemax={state.total} aria-valuenow={state.done}
        className="h-1 max-w-xl overflow-hidden rounded-full bg-border"
      >
        <div
          className="h-full bg-[var(--pos)]"
          style={{ width: `${(state.done / state.total) * 100}%` }}
        />
      </div>

      {/* THE RAIL: a line down the numbered markers joins the steps into one
          sequence, and the current step is marked for assistive technology. */}
      <ol className="flex flex-col">
        {state.steps.map((step, i) => (
          <li
            key={step.id} data-step={step.id}
            aria-current={step.id === next?.id ? "step" : undefined}
            className="relative flex gap-3 pb-4 last:pb-0"
          >
            {i < state.steps.length - 1 && (
              <span
                aria-hidden
                className={cn(
                  "absolute left-[9.5px] top-6 bottom-0 w-px",
                  step.done ? "bg-[var(--pos)]/40" : "bg-border",
                )}
              />
            )}
            <span
              aria-hidden
              className={cn(
                "relative z-10 mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-background text-[11px] font-medium",
                step.done
                  ? "bg-[var(--pos)]/15 text-[var(--pos)]"
                  : "border border-border text-muted-foreground",
              )}
            >
              {step.done ? <Check className="size-3" /> : i + 1}
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-medium">{step.title}</span>
                {step.id === "budget" && (
                  <span className="text-[11px] text-muted-foreground">optional</span>
                )}
              </div>
              {/* THE REASON IS VISIBLE ON THE STEP YOU CAN ACT ON, AND ONE PRESS
                  AWAY ON THE REST — which is the same argument the button below
                  already makes, applied to the prose: these steps are ordered by
                  dependency, so five of the six describe work that cannot usefully
                  be done yet.

                  MEASURED, and it is why this changed. The word budget was extended
                  from `/` to every route, and this surface — which takes over the
                  overview on a first run, and is therefore the first thing anybody
                  ever reads — carried **291 words above the fold** against a budget
                  of 160. 202 of them were these six sentences. Adding Import as a
                  sixth step made it worse; measuring every route is what made it
                  visible at all, because the overview's own word test skips itself
                  on an empty database and an empty database is the only state in
                  which this renders.

                  NOTHING IS DELETED. `Info` keeps the text in the DOM and points
                  the control at it, so a screen reader meets every reason whether or
                  not anybody presses anything — see its header. The checklist
                  becomes what it is for: five things to do and one of them next. */}
              {step.id === next?.id ? (
                <p className="max-w-xl text-[12.5px] leading-relaxed text-muted-foreground">
                  {step.why}
                </p>
              ) : (
                <Info label={step.title.toLowerCase()}>{step.why}</Info>
              )}
              {/* Only the first undone step gets a button. Four equally weighted
                  calls to action is the same as none, and these are ordered by
                  dependency — the second cannot usefully be done first. */}
              {step.id === next?.id && (
                <div className="flex flex-wrap items-center gap-3 pt-1.5">
                  <StepAction
                    step={step} onNavigate={onNavigate} onSync={sync} syncing={syncing}
                  />
                  {/* The sync result, where the button is. A toast at the other
                      end of the page is a message about something that
                      happened somewhere else. */}
                  {step.action === "sync" && result && (
                    <span className="text-[12px] text-muted-foreground">{result}</span>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Row({
  step, onNavigate,
}: { step: Onboarding["steps"][number]; onNavigate?: (tab: string) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
      <span
        aria-hidden
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-full",
          step.done ? "bg-[var(--pos)]/15 text-[var(--pos)]" : "border border-border",
        )}
      >
        {step.done && <Check className="size-2.5" />}
      </span>
      <span className={cn(step.done && "text-muted-foreground")}>{step.title}</span>
      {step.detail && (
        <span className="text-[11.5px] text-muted-foreground">— {step.detail}</span>
      )}
      {!step.done && <StepAction step={step} onNavigate={onNavigate} small />}
    </li>
  );
}

function StepAction({
  step, onNavigate, onSync, syncing, small,
}: {
  step: Onboarding["steps"][number];
  onNavigate?: (tab: string) => void;
  onSync?: () => void;
  syncing?: boolean;
  small?: boolean;
}) {
  const size = small ? "sm" : "default";

  // A step that runs something rather than sending you somewhere.
  if (step.action === "sync") {
    return (
      <Button size={size} variant={small ? "ghost" : "default"} onClick={onSync} disabled={syncing}>
        {syncing
          ? <><Loader2 className="size-3.5 animate-spin" /> Fetching…</>
          : <><RefreshCw className="size-3.5" /> {step.cta}</>}
      </Button>
    );
  }

  // A dashboard tab is client state rather than a route, so it needs a handler
  // and cannot be a link. Anything with an href stays a real link, so it can
  // be opened in a new tab like any other.
  if (step.tab) {
    return (
      <Button
        size={size} variant={small ? "ghost" : "default"}
        onClick={() => onNavigate?.(step.tab!)}
      >
        {step.cta} <ArrowRight className="size-3.5" />
      </Button>
    );
  }
  /* A STEP WITH NOWHERE TO SEND YOU RENDERS NO BUTTON, and `?? "/"` was the bug.
     It invented a destination — the same shape as the `?? 3.5` fallback
     `smoke.spec.ts` records as "silently applies a desktop ceiling to a device
     nobody measured", and with the same result: something that looks enforced and
     means nothing.

     WHAT IT PRODUCED. The `fetch` step offers a Sync button only when there is a
     connection to sync, and `connected` counts ACCOUNTS as well as connections —
     so a reader who added an account by hand, or imported a statement that created
     one, has step one done and `fetch` as the first undone step with nothing to
     offer. It drew a primary button reading "Nothing to sync yet →" that navigated
     to the page they were already on.

     Returning nothing is the honest render. Which step then gets the button is
     `nextActionable`'s problem, one level up, and it is a different question. */
  if (!step.href) return null;

  return (
    <Button size={size} variant={small ? "ghost" : "default"} asChild>
      <Link href={step.href}>{step.cta} <ArrowRight className="size-3.5" /></Link>
    </Button>
  );
}
