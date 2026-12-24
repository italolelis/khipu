"use client";

/* ---------------------------------------------------------------------------
   ASKING A MODEL FOR WORK EXPENSE PROPOSALS, ON THE EMPLOYMENT READING (#62,
   ADR-0037). The Assist, once per page, below the figures.

   THE PROMISE IS THE FEATURE, and it is stated BEFORE the press: how many purchases
   go to a model (merchant, description, amount, date and category, nothing else), in
   how many batches, about what it costs, and that it writes proposals only. The
   estimate is the Service's (`getWorkExpenseProposalPlan`); this file words it and
   claims nothing of its own. The wording says nothing of money coming back or of
   what an item might be worth to the reader: the proposal is about what a purchase
   IS, and Khipu states Form inputs, never a saving (ADR-0036).

   NEVER ON PAGE LOAD OR AFTER A SYNC: the only caller of the job is this button.

   THE JOB IS FOLLOWED BY A ROUTE HANDLER, never an action (AGENTS.md § Performance:
   an action's reply carries the re-rendered page, so polling one re-renders the
   dashboard every tick), with its timer armed outside any state updater and every
   exit clearing the spinner (`classify.tsx` is the pattern).
--------------------------------------------------------------------------- */

import { useEffect, useRef, useState } from "react";
import { Assist } from "@/components/ui/assist";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { proposeTaxWorkExpenses } from "@/app/tax/actions";
import { promiseOf } from "@/components/tax/work-expense-promise";
import type { WorkExpenseProposalPlan } from "@/services/work-expense-proposals";

const POLL_MS = 1500;
/** Ten minutes: a press can be several large batches. */
const POLL_LIMIT = 400;

type JobReply = { job: { status: string; message: string | null; done: number; total: number | null } };

export function WorkExpenseAssist({ plan }: { plan: WorkExpenseProposalPlan }) {
  const refresh = useRefresh();
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const gone = useRef(false);
  // Reset on mount: StrictMode's dev remount runs the cleanup first.
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);

  const press = async () => {
    setProblem(null);
    setNotice(null);
    setPending(true);
    setProgress(null);
    try {
      const out = await callAction(() => proposeTaxWorkExpenses(plan.year));
      if (out.kind !== "done") { setProblem(out.message); return; }
      if (!out.value.ok) { setProblem(out.value.message); return; }
      const { jobId } = out.value;
      for (let tries = 0; tries < POLL_LIMIT; tries++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (gone.current) return;
        const res = await fetch(`/internal/jobs/${jobId}`, { cache: "no-store" });
        if (!res.ok) break;
        const { job } = await res.json() as JobReply;
        if (job.status === "running") {
          if (job.total) setProgress(`batch ${Math.min(job.done + 1, job.total)} of ${job.total}`);
          continue;
        }
        if (job.status === "done") { setNotice(job.message); refresh(); } else setProblem(job.message ?? "The run did not finish.");
        return;
      }
      setProblem("This is taking longer than expected. It keeps running; reload the page in a minute to see its proposals.");
    } catch {
      setProblem("Could not read the run's progress. It may have finished; reload the page to see it.");
    } finally {
      if (!gone.current) { setPending(false); setProgress(null); }
    }
  };

  return (
    <Assist
      title="Look for work expenses"
      promise={promiseOf(plan)}
      connected={plan.connected}
      action={plan.ready ? { label: "Look for work expenses", onClick: () => void press(), pending } : undefined}
    >
      <div className="flex flex-col gap-1.5">
        {!plan.ready && plan.blocked && <p className="text-[12.5px] text-muted-foreground">{plan.blocked}</p>}
        {pending && progress && <p role="status" className="text-[12.5px] text-muted-foreground">Looking through {progress}…</p>}
        {notice && <p role="status" className="text-[12.5px] text-muted-foreground">{notice}</p>}
        {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
      </div>
    </Assist>
  );
}
