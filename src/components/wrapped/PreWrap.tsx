"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { wrapMyYear } from "@/app/account/wrapped/actions";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import type { WrapSource } from "@/services/wrapped";
import { STAGE_CSS, stageVars } from "@/wrapped/stage";
import type { StageColours } from "@/wrapped/types";

/* ---------------------------------------------------------------------------
   The screen before a year is wrapped: each Source and how fresh it is, what
   pressing Wrap does, then the button. Nothing from the story is on it.

   THE PROMISE COMES BEFORE THE PRESS. Wrapping keeps the year as it is on the day
   it is pressed; that is ADR-0042's whole decision, and a reader who imports
   last month's statement tomorrow deserves to know it will not change the story.

   FRESHNESS, IN PLAIN WORDS (#153). Each Source says when it last synced, or for a
   Source read from files, the newest day it holds, so the reader can import a
   Statement before pressing. A Connection that is not connected is said not to be
   synced by the wrap, rather than left to fail. The dates are UTC days from the
   server, formatted the same in both renders, so hydration cannot disagree.

   THE WRAP SYNCS FIRST, SO IT TAKES MINUTES. The poll waits long enough for a
   bank that is slow, and shows the job's own phase while it does.

   THE POLL IS A ROUTE HANDLER (`/internal/jobs/<id>`), never an action, and its
   timer is armed in the handler, never in a state updater (AGENTS.md §
   Performance). When the job is done the page refreshes and the server draws the
   story from the snapshot it just stored.
--------------------------------------------------------------------------- */

const POLL_MS = 1000;
/* Ten minutes: a pull has taken over two, and the wrap runs every Source's before its own work. */
const POLL_LIMIT = 600;

const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const DAY_MONTH_YEAR = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const DAY_MS = 86_400_000;

/** "today", "yesterday", "on 30 November", with the year when it is not this one. */
function when(day: string, today: string): string {
  const at = Date.parse(`${day}T00:00:00Z`);
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - at) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `on ${(day.slice(0, 4) === today.slice(0, 4) ? DAY_MONTH : DAY_MONTH_YEAR).format(at)}`;
}

/** How fresh one Source is, as a sentence or two. */
function freshness(s: WrapSource, today: string): string {
  if (s.route === "file") {
    const newest = s.latest ? `The newest transaction is from ${when(s.latest, today).replace(/^on /, "")}.` : "No transactions yet.";
    return `Imported from files. ${newest}`;
  }
  const last = s.lastSynced ? `Last synced ${when(s.lastSynced, today)}.` : "Not synced yet.";
  return s.willSync ? last : `${last} It is not connected, so wrapping cannot sync it.`;
}

export function PreWrap({ year, today, sources, stage, closeHref = "/account/wrapped" }: {
  year: number;
  /** The frame's colours, from the design this year will be wrapped under. */
  stage: StageColours;
  /** The server's day, `YYYY-MM-DD`, that each Source's age is read against. */
  today: string;
  sources: readonly WrapSource[];
  closeHref?: string;
}) {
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
        const { job } = await res.json() as { job: { status: string; phase: string | null; message: string | null } };
        if (job.status === "running") { setMessage(job.phase); continue; }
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
    <div className="wr-stage" style={stageVars(stage)}>
      <style href="wrapped-stage" precedence="default">{STAGE_CSS}</style>
      <section className="wr-pre" aria-labelledby="wr-pre-title">
        <h1 id="wr-pre-title">Your {year} is ready to wrap.</h1>
        <p>
          Wrapping syncs your sources one last time, refreshes prices, then counts your transactions from
          1 January to the Wrapped cutoff and keeps what it finds. Your wrapped year stays as it is, even if
          you import more transactions later.
        </p>
        {sources.length ? (
          <ul className="wr-pre-sources" aria-label="Your sources">
            {sources.map((s) => (
              <li key={s.name}><strong>{s.name}</strong> <span>{freshness(s, today)}</span></li>
            ))}
          </ul>
        ) : <p>You have no sources yet, so there is nothing to sync.</p>}
        <div className="wr-pre-actions">
          <button type="button" onClick={wrap} disabled={pending} aria-busy={pending}>{pending ? `Wrapping ${year}…` : `Wrap ${year}`}</button>
          <Link href={closeHref}>Back to Insights</Link>
        </div>
        <p role="status">{message ?? ""}</p>
      </section>
    </div>
  );
}
