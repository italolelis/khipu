"use client";

/* ---------------------------------------------------------------------------
   WHAT A LINE ASKS OF THE READER, edited where the figure is (#47, ADR-0036
   "ask last"). A line hands its needs as data (`FormNeed`); this draws the
   editors that belong in its drawer and nothing else. What a value means and who
   may set it are the Service's.

   NOT THE TAX CLASSIFICATIONS. The same securities withhold many lines, so they
   are one task on the reading (`./classify.tsx`), and a line's cause points at
   it. Drawn here they were one card and one Save per security, in every drawer.

   ONE FORM, ONE SAVE. The Ownership shares a line applied are one small form:
   change the ones that differ and save them together. Charges found in the
   transactions are one list and one Confirm, which records each through the
   property Service's own accept Operation, so the Cost is the same one the
   property page would have written.
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { callAction } from "@/lib/call-action";
import { Money } from "@/components/ui/money";
import { parseAmount } from "@/lib/money/parse";
import { useRefresh } from "@/lib/use-refresh";
import type { FormNeed } from "@/lib/tax/types";
import { setAccountShare } from "@/app/tax/actions";
import { acceptProposal } from "@/app/property/actions";

type Share = Extract<FormNeed, { kind: "ownership-share" }>;
type Found = Extract<FormNeed, { kind: "cost-proposals" }>;

const heading = "text-[11px] font-medium tracking-wide text-muted-foreground uppercase";

export function LineNeeds({ needs }: { needs: FormNeed[] }) {
  const shares = needs.filter((n): n is Share => n.kind === "ownership-share");
  const found = needs.filter((n): n is Found => n.kind === "cost-proposals");
  if (!shares.length && !found.length) return null;
  return (
    <div className="flex flex-col gap-5">
      {found.map((f) => <FoundCharges key={`${f.propertyId}:${f.costKind}`} need={f} />)}
      {shares.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className={heading}>Your share of each account</h3>
          <Shares shares={shares} />
        </section>
      )}
    </div>
  );
}

/** Rows shown before the rest fold into "N more": a year of monthly debits fits, a decade does not. */
const FOUND_SHOWN = 12;

function FoundCharges({ need }: { need: Found }) {
  const refresh = useRefresh();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const rows = all ? need.proposals : need.proposals.slice(0, FOUND_SHOWN);
  const hidden = need.proposals.length - rows.length;
  const n = need.proposals.length;

  const confirm = async () => {
    setPending(true);
    setProblem(null);
    for (const p of need.proposals) {
      const r = await callAction(() => acceptProposal(need.propertyId, p.key, need.costKind));
      if (r.kind !== "done") { setProblem(r.message); break; }
      if (!r.value.ok) { setProblem(r.value.message); break; }
    }
    setPending(false);
    refresh();
  };

  return (
    <section className="flex flex-col gap-2">
      <h3 className={heading}>Found in your transactions</h3>
      <ul className="flex flex-col text-[12.5px]">
        {rows.map((p) => (
          <li key={p.key} className="flex min-w-0 items-baseline gap-3 border-b border-border/60 py-1 last:border-0">
            <span className="shrink-0 tabular-nums text-muted-foreground">{p.date}</span>
            <span className="min-w-0 flex-1 truncate" title={p.description}>{p.description}</span>
            <span className="shrink-0 tabular-nums"><Money n={p.amount} currency={need.currency} decimals /></span>
          </li>
        ))}
        {hidden > 0 && (
          <li className="py-1">
            <button type="button" className="text-muted-foreground underline underline-offset-2" onClick={() => setAll(true)}>
              {hidden} more
            </button>
          </li>
        )}
        <li className="flex items-baseline gap-3 py-1 font-medium">
          <span className="flex-1">Total, {n} {n === 1 ? "debit" : "debits"}</span>
          <span className="tabular-nums"><Money n={need.total} currency={need.currency} decimals /></span>
        </li>
      </ul>
      <Button size="sm" className="self-start" disabled={pending} onClick={() => void confirm()}>
        Confirm {n === 1 ? "it" : `all ${n}`} as {need.label}
      </Button>
      <p className="text-[12px] text-muted-foreground">Each is recorded as a cost of the property and linked to its transaction. Not counted until you confirm.</p>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </section>
  );
}

const pctOf = (share: number) => String(Math.round(share * 10_000) / 100);

function Shares({ shares }: { shares: Share[] }) {
  const refresh = useRefresh();
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(shares.map((s) => [s.accountId, pctOf(s.share)])));
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const parsed = (s: Share) => parseAmount(text[s.accountId] ?? "").value;
  const valid = (s: Share) => { const p = parsed(s); return p !== null && p > 0 && p <= 100; };
  const changed = shares.filter((s) => valid(s) && parsed(s) !== Number(pctOf(s.share)));
  const invalid = shares.some((s) => !valid(s));

  const write = async (calls: Array<() => ReturnType<typeof setAccountShare>>) => {
    setPending(true);
    setProblem(null);
    for (const call of calls) {
      const r = await callAction(call);
      if (r.kind !== "done") { setProblem(r.message); break; }
      if (!r.value.ok) { setProblem(r.value.message); break; }
    }
    setPending(false);
    refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      {shares.map((s) => (
        <div key={s.accountId} className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{s.account}</span>
          <NumberInput value={text[s.accountId] ?? ""} onValueChange={(v) => setText((t) => ({ ...t, [s.accountId]: v }))}
            aria-label={`Your share of ${s.account}, in percent`} className="h-8 w-20" />
          <span className="text-muted-foreground">%</span>
          {s.basis === "READER" && (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => void write([() => setAccountShare(s.accountId, null)])}>
              Use the default
            </Button>
          )}
        </div>
      ))}
      <p className="text-[12px] text-muted-foreground">
        {shares.some((s) => s.basis === "JOINT_DEFAULT")
          ? `A joint account is half yours by default (${shares.find((s) => s.authority)?.authority ?? "the law's presumption"}). Change it if yours differs.`
          : "As you set it."}
      </p>
      <Button size="sm" variant="outline" className="self-start" disabled={pending || invalid || changed.length === 0}
        onClick={() => void write(changed.map((s) => () => setAccountShare(s.accountId, parsed(s)! / 100)))}>
        Save {changed.length > 1 ? `${changed.length} shares` : "share"}
      </Button>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}
