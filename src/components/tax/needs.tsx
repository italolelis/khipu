"use client";

/* ---------------------------------------------------------------------------
   WHAT A LINE ASKS OF THE READER, edited where the figure is (#47, ADR-0036
   "ask last"). A line hands its needs as data (`FormNeed`): the Ownership
   shares it applied, and the securities whose Tax classification would fill it.
   This draws one editor per need and nothing else; what a value means and who
   may set it are the Service's.

   PROPOSALS ARE CONFIRMED TOGETHER. A model's proposal is shown with the page it
   cites, counts for nothing until confirmed, and confirming is one press for
   every proposal the line lists, because a portfolio of funds is otherwise the
   same click many times (ADR-0031).
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { callAction } from "@/lib/call-action";
import { parseAmount } from "@/lib/money/parse";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import type { FormNeed } from "@/lib/tax/types";
import {
  classifyTaxSecurity, confirmTaxProposals, researchTaxClassifications, setAccountShare,
} from "@/app/tax/actions";

type Reply = { ok: true } | { ok: false; message: string };

function useWrite() {
  const refresh = useRefresh();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (call: () => Promise<Reply>, after?: () => void) => {
    setPending(true);
    setProblem(null);
    const r = await callAction(call);
    setPending(false);
    if (r.kind !== "done") setProblem(r.message);
    else if (!r.value.ok) setProblem(r.value.message);
    else { after?.(); refresh(); }
  };
  return { run, pending, problem };
}

type Classification = Extract<FormNeed, { kind: "tax-classification" }>;
type Share = Extract<FormNeed, { kind: "ownership-share" }>;

/** `year` is the pack's: a classification is asked for under the country that year was prepared under. */
export function LineNeeds({ year, needs }: { year: number; needs: FormNeed[] }) {
  const classes = needs.filter((n): n is Classification => n.kind === "tax-classification");
  const shares = needs.filter((n): n is Share => n.kind === "ownership-share");
  if (!classes.length && !shares.length) return null;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">What it needs from you</h3>
      {classes.length > 0 && <Classifications year={year} needs={classes} />}
      {shares.map((s) => <ShareEditor key={s.accountId} need={s} />)}
    </section>
  );
}

function Classifications({ year, needs }: { year: number; needs: Classification[] }) {
  const { run, pending, problem } = useWrite();
  const [asked, setAsked] = useState(false);
  const proposed = needs.filter((n) => n.proposal);
  return (
    <div className="flex flex-col gap-2">
      {needs.map((n) => <ClassificationRow key={n.securityId} year={year} need={n} />)}
      <div className="flex flex-wrap gap-2">
        {proposed.length > 0 && (
          <Button size="sm" variant="outline" disabled={pending}
            onClick={() => void run(() => confirmTaxProposals(year, proposed.map((n) => n.securityId)))}>
            Confirm {proposed.length === 1 ? "the proposal" : `all ${proposed.length} proposals`}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={pending || asked}
          onClick={() => void run(() => researchTaxClassifications(year), () => setAsked(true))}>
          Ask a model to propose
        </Button>
      </div>
      <p className="text-[12px] text-muted-foreground">
        {asked
          ? "Researching. Proposals appear here when it finishes, and change no figure until you confirm them."
          : "A model reads each fund's own documents and proposes a type with its source. Nothing changes until you confirm."}
      </p>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}

function ClassificationRow({ year, need }: { year: number; need: Classification }) {
  const { run, pending, problem } = useWrite();
  const [value, setValue] = useState(need.proposal?.value ?? "");
  const label = (v: string) => need.choices.find((c) => c.value === v)?.label ?? v;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg p-3 ring-1 ring-border">
      <p>{need.name}{need.isin && <span className="ml-2 font-mono text-[11.5px] text-muted-foreground">{need.isin}</span>}</p>
      {need.proposal && (
        <p className="text-[12px] text-muted-foreground">
          Proposed: {label(need.proposal.value)}
          {need.proposal.citation && <> · <a href={need.proposal.citation} target="_blank" rel="noreferrer" className="underline">source</a></>}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={`What ${need.name} is`} className={cn(inputClass, "h-8 w-auto")} value={value}
          onChange={(e) => setValue(e.target.value)}>
          <option value="" disabled>Choose what it is</option>
          {need.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        <Button size="sm" variant="outline" disabled={!value || pending}
          onClick={() => void run(() => classifyTaxSecurity(year, need.securityId, value))}>
          Save
        </Button>
      </div>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}

function ShareEditor({ need }: { need: Share }) {
  const { run, pending, problem } = useWrite();
  const [text, setText] = useState(String(Math.round(need.share * 10_000) / 100));
  const pct = parseAmount(text).value;
  const valid = pct !== null && pct > 0 && pct <= 100;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg p-3 ring-1 ring-border">
      <p>Your share of {need.account}</p>
      <p className="text-[12px] text-muted-foreground">
        {need.basis === "JOINT_DEFAULT"
          ? `Joint, so half by default (${need.authority}). Change it if yours differs.`
          : "As you set it."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <NumberInput value={text} onValueChange={setText} aria-label={`Your share of ${need.account}, in percent`} className="h-8 w-24" />
        <span className="text-muted-foreground">%</span>
        <Button size="sm" variant="outline" disabled={!valid || pending}
          onClick={() => { if (valid) void run(() => setAccountShare(need.accountId, pct / 100)); }}>
          Save
        </Button>
        {need.basis === "READER" && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => void run(() => setAccountShare(need.accountId, null))}>
            Use the default
          </Button>
        )}
      </div>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}
