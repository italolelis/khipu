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
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Sparkles } from "lucide-react";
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
  const [asked, setAsked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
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

  const propose = async () => {
    setPending(true);
    setProblem(null);
    if (await run(() => researchTaxClassifications(year))) setAsked(true);
    setPending(false);
  };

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
          <Button size="sm" variant="outline" disabled={pending || asked} onClick={() => void propose()}>
            <Sparkles aria-hidden /> Propose with AI
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {asked && (
            <p className="text-[12.5px] text-muted-foreground">
              A model is reading each fund&apos;s documents. Its proposals appear here when it finishes, with their sources.
            </p>
          )}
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
