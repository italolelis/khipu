"use client";

/* ---------------------------------------------------------------------------
   CLASSIFYING SECURITIES, AS ONE TASK (#47, ADR-0031). Every security a reading's
   lines are waiting on, once, in one compact table, with one Save.

   IT WAS ONE CARD PER SECURITY IN EVERY LINE'S DRAWER, each with its own select
   and its own Save, and the selects ran past the drawer's edge. The same
   seventeen securities withheld five lines, so the reader met the same cards five
   times, and "Ask a model to propose" sat under all of them where nobody saw it.
   Now the lines name the task and the task is here, once, on the reading.

   PRE-FILLED BEFORE ANY MODEL. A proposal arrives pre-selected: the Source's
   asset class through the pack's own map (`FormsPack.classificationFromAssetClass`),
   or a model's, with the document it cited. Neither counts until Save, which
   confirms a model's proposal as the model's (so its citation stays on file) and
   records anything else as the reader's own. One press for the whole table.

   GENERIC: the values, their labels and what a proposal means come from the pack
   through the need (`FormNeed`), so a country adds no code here.

   "PROPOSE WITH AI" FOLLOWS ITS JOB TO THE END. It used to call the action, print
   a fixed "a model is reading" sentence and disable itself for good; the job
   then failed on the model's token limit and nothing said so. The button now
   spins with the job's batch progress, and when the job ends it says what came
   back (the job's own message) or why it failed, and is usable again. The poll
   is the route handler `/internal/jobs/<id>`, never an action, and its timer is
   armed outside any state updater (AGENTS.md § Performance); `SuggestGoals` is
   the pattern.
--------------------------------------------------------------------------- */

import { useEffect, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { inputClass } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import type { FormNeed } from "@/lib/tax/types";
import { classifyTaxSecurity, confirmTaxProposals, researchTaxClassifications } from "@/app/tax/actions";

type Need = Extract<FormNeed, { kind: "tax-classification" }>;

/** Where a line's "choose what each security is" goes. */
export const CLASSIFY_ID = "classify";

const POLL_MS = 1500;
/** Ten minutes: a batch reads documents on the web, and a portfolio can be several batches. */
const POLL_LIMIT = 400;

type Progress = { done: number; total: number | null };
type JobReply = { job: { status: string; message: string | null; done: number; total: number | null } };

function sourceTag(n: Need, value: string) {
  if (!value) return <span className="text-muted-foreground">Not chosen</span>;
  if (n.proposal && n.proposal.value === value) {
    if (n.proposal.from === "SOURCE") return <Badge variant="outline" className="text-[10.5px]">From your broker</Badge>;
    return (
      <span className="flex items-center gap-1.5">
        <Badge variant="outline" className="text-[10.5px]">Proposed by a model</Badge>
        {n.proposal.citation && <a href={n.proposal.citation} target="_blank" rel="noreferrer" className="text-[12px] underline">source</a>}
      </span>
    );
  }
  return <Badge variant="secondary" className="text-[10.5px]">Yours</Badge>;
}

export function ClassificationTask({ year, needs }: { year: number; needs: Need[] }) {
  const refresh = useRefresh();
  /* THE READER'S EDITS ONLY: a proposal that arrives after a refresh is pre-selected too. */
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const valueOf = (n: Need) => chosen[n.securityId] ?? n.proposal?.value ?? "";
  const [pending, setPending] = useState(false);
  /* Null when no proposal job is running; its batch progress while one is. */
  const [proposing, setProposing] = useState<Progress | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const gone = useRef(false);
  // Reset on mount: StrictMode's dev remount runs the cleanup first, and a flag
  // left `true` stops the poll from ever clearing its spinner.
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);
  const toSave = needs.filter((n) => valueOf(n));
  const proposed = needs.filter((n) => n.proposal).length;

  const run = async (call: () => Promise<{ ok: true } | { ok: false; message: string }>): Promise<boolean> => {
    const r = await callAction(call);
    if (r.kind !== "done") { setProblem(r.message); return false; }
    if (!r.value.ok) { setProblem(r.value.message); return false; }
    return true;
  };

  const save = async () => {
    setPending(true);
    setProblem(null);
    /* A model's proposal saved as it stands is CONFIRMED, keeping its citation;
       anything else, a broker's label included, is the reader's own choice. */
    const confirm = toSave.filter((n) => n.proposal?.from === "MODEL" && n.proposal.value === valueOf(n));
    const own = toSave.filter((n) => !confirm.includes(n));
    let ok = confirm.length ? await run(() => confirmTaxProposals(year, confirm.map((n) => n.securityId))) : true;
    for (const n of own) {
      if (!ok) break;
      ok = await run(() => classifyTaxSecurity(year, n.securityId, valueOf(n)));
    }
    setPending(false);
    refresh();
  };

  /* EVERY EXIT CLEARS `proposing`, a throw included (`finally`): a spinner left on
     over a job that has ended is the silence this replaced. */
  const propose = async () => {
    setProblem(null);
    setNotice(null);
    setProposing({ done: 0, total: null });
    try {
      const out = await callAction(() => researchTaxClassifications(year));
      if (out.kind !== "done") { setProblem(out.message); return; }
      const started = out.value;
      if (!started.ok) { setProblem(started.message); return; }
      for (let tries = 0; tries < POLL_LIMIT; tries++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (gone.current) return;
        const res = await fetch(`/internal/jobs/${started.jobId}`, { cache: "no-store" });
        if (!res.ok) break;
        const { job } = await res.json() as JobReply;
        if (job.status === "running") { setProposing({ done: job.done, total: job.total }); continue; }
        if (job.status === "done") {
          setNotice(job.message);
          refresh();
        } else {
          setProblem(job.message ?? "The proposal did not finish.");
        }
        return;
      }
      setProblem("This is taking longer than expected. It keeps running; reload the page in a minute to see its proposals.");
    } catch {
      setProblem("Could not read the proposal's progress. It may have finished; reload the page to see it.");
    } finally {
      if (!gone.current) setProposing(null);
    }
  };

  /* "batch 2 of 5" once the job has said how many there are. */
  const progressOf = (p: Progress) => (p.total ? ` batch ${Math.min(p.done + 1, p.total)} of ${p.total}` : "");

  const columns: Array<Column<Need>> = [
    {
      key: "name", header: "Security", sort: (n) => n.name, search: (n) => `${n.name} ${n.isin ?? ""}`,
      render: (n) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{n.name}</span>
          {n.isin && <span className="font-mono text-[11px] text-muted-foreground">{n.isin}</span>}
        </span>
      ),
    },
    {
      key: "value", header: "What it is", width: "40%",
      render: (n) => (
        <select aria-label={`What ${n.name} is`} value={valueOf(n)} disabled={pending}
          onChange={(e) => setChosen((c) => ({ ...c, [n.securityId]: e.target.value }))}
          className={cn(inputClass, "h-8 w-full min-w-0 max-w-full truncate")}>
          <option value="">Choose…</option>
          {n.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      ),
    },
    { key: "from", header: "From", secondary: true, render: (n) => sourceTag(n, valueOf(n)) },
  ];

  return (
    <div id={CLASSIFY_ID} className="scroll-mt-4">
      <Section
        title={`${needs.length} ${needs.length === 1 ? "security needs" : "securities need"} a type`}
        description="It decides which line a payment or sale belongs on. Proposals are pre-selected and count for nothing until you save."
        actions={
          <Button size="sm" variant="outline" disabled={pending || proposing !== null} aria-busy={proposing !== null}
            onClick={() => void propose()}>
            {proposing
              ? <><Loader2 className="animate-spin" aria-hidden /> Proposing…{progressOf(proposing)}</>
              : <><Sparkles aria-hidden /> Propose with AI</>}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {notice && <p role="status" className="text-[12.5px] text-muted-foreground">{notice}</p>}
          <DataTable rows={needs} columns={columns} rowKey={(n) => n.securityId} pageSize={25}
            searchPlaceholder="Filter securities…" />
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" disabled={pending || toSave.length === 0} onClick={() => void save()}>
              Save {toSave.length} {toSave.length === 1 ? "change" : "changes"}
            </Button>
            {proposed > 0 && <span className="text-[12.5px] text-muted-foreground">{proposed} pre-selected from a proposal</span>}
          </div>
          {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
        </div>
      </Section>
    </div>
  );
}
