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
   change the ones that differ and save them together.
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { callAction } from "@/lib/call-action";
import { parseAmount } from "@/lib/money/parse";
import { useRefresh } from "@/lib/use-refresh";
import type { FormNeed } from "@/lib/tax/types";
import { setAccountShare } from "@/app/tax/actions";

type Share = Extract<FormNeed, { kind: "ownership-share" }>;

export function LineNeeds({ needs }: { needs: FormNeed[] }) {
  const shares = needs.filter((n): n is Share => n.kind === "ownership-share");
  if (!shares.length) return null;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Your share of each account</h3>
      <Shares shares={shares} />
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
