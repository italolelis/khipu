"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dismissJobs } from "@/app/jobs/actions";
import type { Job } from "@/lib/jobs";
import type { JobLabel } from "@/lib/job-label";

/** A job as `/internal/jobs` serves it: named, not keyed. */
type LabelledJob = Job & Partial<JobLabel>;
import { cn } from "@/lib/utils";
import { JOBS_CHANGED, JOBS_FINISHED, JOBS_POLLED, type JobsPolled } from "@/lib/job-events";

/* ---------------------------------------------------------------------------
   What the app is doing, when it is doing it somewhere you cannot see.

   Syncs no longer live inside the request that started them, so there is
   nothing for the page to await and nothing to spin. This reads the job rows
   instead — which means it tells the truth after a reload, in a second tab, or
   on a machine that was never the one that pressed the button.

   IT POLLS ONLY WHILE SOMETHING IS RUNNING. A fixed interval would hammer a
   local database for ever to learn nothing; this starts when a job is live,
   backs off when the tab is hidden, and stops entirely once everything has
   finished. `refresh()` is exported through a window event so the sync buttons
   can wake it the moment they start something, rather than the reader waiting
   out a poll interval to see that anything happened.

   A FINISHED JOB STAYS UNTIL IT IS READ. The whole point is that the work
   outlives the page: a result that vanished on completion would leave someone
   who closed their laptop mid-sync exactly as uninformed as before.

   ONE POLLER, TWO PLACES TO SEE IT (ADR-0048). There is no bar across the page to
   hold it now, so it is at the foot of the rail on a wide screen and in the header on
   a phone, and CSS shows one of them. The polling is a provider in the frame rather
   than an effect in the view, because two mounted views would be two pollers, and
   doubling this request is a bug this file has already had once.
--------------------------------------------------------------------------- */

const ACTIVE_MS = 1500;
const IDLE_MS = 15_000;

type JobsState = { jobs: Job[]; poll: () => Promise<Job[] | null> };

const JobsContext = createContext<JobsState>({ jobs: [], poll: async () => null });

/** Polls once for the whole frame. Mounted by `Frame`, round its two bars and never round the
    page: see `ChromeState` there. */
export function JobsProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* A ROUTE HANDLER, NOT THE SERVER ACTION IT USED TO CALL.
   *
   * A server action's response always carries the re-rendered RSC payload of the
   * current page, so this poll was re-rendering the whole dashboard — 95.9 kB and
   * about a second, every 1.5 seconds during a sync. The dev server never stopped
   * compiling and anything the reader clicked queued behind it. Same data, same
   * scoping, roughly a kilobyte. See src/app/internal/jobs/route.ts. */
  /** Returns what it fetched, so the caller can set the next interval from it. */
  const poll = useCallback(async (): Promise<Job[] | null> => {
    // Taken BEFORE the request: a card believes only a poll asked after its sync began.
    const askedAt = Date.now();
    try {
      const r = await fetch("/internal/jobs", { cache: "no-store" });
      if (!r.ok) return null;
      const next = await r.json() as Job[];
      setJobs(next);
      const running = next.flatMap((j) => j.status === "running" && j.target ? [j.target] : []);
      window.dispatchEvent(new CustomEvent<JobsPolled>(JOBS_POLLED, { detail: { askedAt, running } }));
      return next;
    } catch { return null; /* a poll that fails is not news */ }
  }, []);

  useEffect(() => {
    let cancelled = false;

    /* THE TIMER IS ARMED HERE, NOT INSIDE A STATE UPDATER — and that one detail
     * was an exponential request storm.
     *
     * This used to schedule the next tick from inside `setJobs(cur => …)`, to
     * read the live-job flag without a stale closure. It works in production and
     * detonates in development: React StrictMode deliberately invokes updater
     * functions TWICE to surface impurity, and scheduling a timer is an impurity.
     * So every tick armed two timers, each of which armed two more. 2ⁿ.
     *
     * That is the bug behind everything reported on this page: a dev server that
     * got slower the longer it ran, "Compiling…" without pause, saves queued
     * behind hundreds of in-flight requests, and 3,254 requests in one session.
     * It hid from every measurement I took because it needs many ticks to become
     * visible and my tests ran for twenty-five seconds.
     *
     * The fix is to use the value the poll returned rather than reaching into
     * state — no updater, no side effect in one, and no stale closure either. */
    const arm = (ms: number) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(tick, ms);
    };

    /* A LOCAL, NOT STATE, for the reason above: read and written here, in the
       tick, never in an updater. Running-to-idle is the moment work landed. */
    let wasLive = false;
    const tick = async () => {
      if (cancelled) return;
      const jobs = document.hidden ? null : await poll();
      if (cancelled) return;
      const live = jobs?.some((j) => j.status === "running") ?? false;
      if (jobs && wasLive && !live) window.dispatchEvent(new CustomEvent(JOBS_FINISHED));
      if (jobs) wasLive = live;
      arm(live ? ACTIVE_MS : IDLE_MS);
    };

    /* ASK THE SERVER TO CONSIDER REFRESHING PRICES. Once, on mount.
     *
     * This is the trigger the app never had. Everything needed to price a
     * portfolio automatically already existed and nothing ever ran it, so the
     * closes aged until somebody remembered the button in Settings.
     *
     * NO TIMER, AND NO DECISION MADE HERE. Both are deliberate. A timer is how
     * this component previously produced 3,254 requests in one session, and a
     * client that judged staleness would need the price dates, the last
     * attempt and the running-job list pushed to it to do so. The route owns
     * all three and answers in a few bytes; if it starts something, the poll
     * below sees it on its first tick and the chip appears by itself.
     *
     * PRICES ONLY. A bank sync used to be asked for here too, and ADR-0017
     * removed it: a Connection syncs when the reader presses Sync, never because
     * a page was opened. Do not put one back; `internal-routes.test.ts` fails
     * if this file or any other names the old route.
     *
     * Not awaited before `tick()`: a slow or failing check must not delay the
     * status the reader can already see. */
    void fetch("/internal/prices/refresh", { method: "POST", cache: "no-store" })
      .then((r) => r.ok && r.json())
      .then((r) => { if (r && r.started) void poll(); })
      .catch(() => { /* a check that could not be made is not news */ });

    void tick();
    const wake = () => { void poll(); };
    window.addEventListener(JOBS_CHANGED, wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
      window.removeEventListener(JOBS_CHANGED, wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [poll]);

  return <JobsContext.Provider value={{ jobs, poll }}>{children}</JobsContext.Provider>;
}

/** What is running, or how the last run ended. Nothing at all when there is neither. */
export function JobStatus({ placement }: { placement: "rail" | "bar" }) {
  const { jobs, poll } = useContext(JobsContext);
  const [open, setOpen] = useState(false);
  const rail = placement === "rail";
  const running = jobs.filter((j) => j.status === "running");
  const finished = jobs.filter((j) => j.status !== "running");
  // Nothing running and nothing unread — say nothing at all.
  if (!running.length && !finished.length) return null;

  const failed = finished.some((j) => j.status === "failed" || j.status === "interrupted");

  return (
    <div className={cn("relative", rail && "w-full")}>
      <button
        type="button" onClick={() => setOpen((o) => !o)}
        aria-expanded={open} aria-haspopup="dialog"
        className={cn(
          "flex min-h-9 items-center gap-2 rounded-lg text-left text-sm hover:bg-accent",
          rail ? "w-full px-3" : "min-h-11 px-2",
          failed ? "text-[var(--warn)]" : "text-muted-foreground",
        )}
      >
        {running.length ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
          : failed ? <AlertCircle className="size-4 shrink-0" aria-hidden />
          : <CheckCircle2 className="size-4 shrink-0 text-[var(--pos)]" aria-hidden />}
        {/* THE WORDS ARE FOR THE RAIL. A phone's header has the wordmark, the Sources
            status and an avatar in 390px, so there the glyph stands alone and the
            sentence is the button's name. */}
        <span className={rail ? "rail-label min-w-0 truncate" : "sr-only"}>
          {running.length
            ? `${running[0]!.phase ?? "Working…"}${running.length > 1 ? ` +${running.length - 1}` : ""}`
            : failed ? "Sync finished with problems" : "Last sync finished"}
        </span>
      </button>

      {open && (
        <>
          <button
            type="button" aria-hidden tabIndex={-1}
            className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)}
          />
          <div
            role="dialog" aria-label="Sync activity"
            className={cn(
              "z-50 w-[min(22rem,calc(100vw-1rem))] rounded-xl border border-border bg-popover p-2 shadow-lg",
              /* FIXED IN THE RAIL, which scrolls: an absolute panel wider than its own
                 scroll container is clipped by it. */
              rail ? "fixed bottom-20 left-3" : "absolute right-0 mt-1.5",
            )}
          >
            <ul className="flex flex-col">
              {jobs.map((j) => <Row key={j.id} job={j} />)}
            </ul>
            {finished.length > 0 && (
              <div className="flex justify-end border-t border-border pt-1.5">
                <Button
                  size="xs" variant="ghost"
                  onClick={() => { void dismissJobs().then(poll); }}
                >
                  <X className="size-3" /> Clear finished
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ job }: { job: LabelledJob }) {
  const icon = job.status === "running" ? <Loader2 className="size-3.5 animate-spin" />
    : job.status === "done" ? <CheckCircle2 className="size-3.5 text-[var(--pos)]" />
    : <AlertCircle className="size-3.5 text-[var(--warn)]" />;

  return (
    <li className="flex gap-2.5 rounded-lg px-2 py-1.5">
      <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-1.5 text-base">
          <RefreshCw className="size-3 text-muted-foreground" aria-hidden />
          {job.label ?? job.target ?? job.kind}
        </span>
        {/* WHERE THE FIGURES CAME FROM, for the one job whose name cannot say
            it. "prices" alone left the reader asking prices of what. */}
        {job.about && (
          <span className="text-sm text-muted-foreground">{job.about}</span>
        )}
        <span className="text-sm text-muted-foreground">
          {job.phase ?? job.message ?? "…"}
        </span>
      </span>
    </li>
  );
}
