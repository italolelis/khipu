"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { wrapMyYear } from "@/app/insights/wrapped/actions";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { STAGE_CSS } from "@/wrapped/stage";

/* ---------------------------------------------------------------------------
   The screen before a year is wrapped: what pressing Wrap does, then the button.

   THE PROMISE COMES BEFORE THE PRESS. Wrapping keeps the year as it is on the day
   it is pressed; that is ADR-0042's whole decision, and a reader who imports
   last month's statement tomorrow deserves to know it will not change the story.
   #153 puts the freshness check and the last sync in front of this button; the
   tracer bullet wraps what is already there.

   THE POLL IS A ROUTE HANDLER (`/internal/jobs/<id>`), never an action, and its
   timer is armed in the handler, never in a state updater (AGENTS.md §
   Performance). When the job is done the page refreshes and the server draws the
   story from the snapshot it just stored.
--------------------------------------------------------------------------- */

const POLL_MS = 1000;
const POLL_LIMIT = 120;

export function PreWrap({ year, closeHref = "/insights" }: { year: number; closeHref?: string }) {
  const refresh = useRefresh();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);

  const wrap = async () => {
    setMessage(null);
    setPending(true);
    try {
      const out = await callAction(() => wrapMyYear(year));
      if (out.kind !== "done") { setMessage(out.message); return; }
      if (!out.value.ok) { setMessage(out.value.message); return; }
      for (let tries = 0; tries < POLL_LIMIT; tries++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (gone.current) return;
        const res = await fetch(`/internal/jobs/${out.value.jobId}`, { cache: "no-store" });
        if (!res.ok) break;
        const { job } = await res.json() as { job: { status: string; message: string | null } };
        if (job.status === "running") continue;
        if (job.status === "done") refresh();
        else setMessage(job.message ?? `Your ${year} could not be wrapped.`);
        return;
      }
      setMessage("This is taking longer than expected. It keeps running; reload the page in a minute.");
    } catch {
      setMessage("Could not read the wrap's progress. It may have finished; reload the page to see it.");
    } finally {
      if (!gone.current) setPending(false);
    }
  };

  return (
    <div className="wr-stage">
      <style href="wrapped-stage" precedence="default">{STAGE_CSS}</style>
      <section className="wr-pre" aria-labelledby="wr-pre-title">
        <h1 id="wr-pre-title">Your {year} is ready to wrap.</h1>
        <p>
          Wrapping counts your transactions from 1 January to the Wrapped cutoff and keeps what it finds.
          Your wrapped year stays as it is, even if you import more transactions later.
        </p>
        <div className="wr-pre-actions">
          <button type="button" onClick={wrap} disabled={pending} aria-busy={pending}>{pending ? `Wrapping ${year}…` : `Wrap ${year}`}</button>
          <Link href={closeHref}>Back to Insights</Link>
        </div>
        <p role="status">{message ?? ""}</p>
      </section>
    </div>
  );
}
