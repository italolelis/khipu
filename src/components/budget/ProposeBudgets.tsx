"use client";
import { useState, useTransition } from "react";
import { AlertTriangle, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Assist } from "@/components/ui/assist";
import { acceptBudgets, aiProposeBudgets } from "@/app/categories/budget-actions";
import type { BudgetSummary } from "@/lib/categories";
import type { CheckedBudget } from "@/lib/ai/validate";
import { Money, WithAmounts } from "@/components/ui/money";
import { NumberInput } from "@/components/ui/number-input";
import { amountOf } from "@/lib/money/parse";
import { currencySymbol } from "@/lib/format";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   What a model would change about the plan.

   TWO SEPARATE THINGS, AND THEY USED TO BE ONE COMPONENT. The arithmetic —
   income minus budgeted — is always true and is the page's headline, so it now
   lives in the view, in the `Page` hero where every other screen puts its
   figure. This is only the judgement: never saved automatically, and every row
   shows the deterministic baseline beside the model's number so the reader can
   see what the model actually changed rather than taking a figure on faith.

   Splitting them was the point. As one component the hero was nested two levels
   deep inside something called `BudgetPlan` inside a folder called `settings`,
   which is why Budget was the only screen whose headline could not be found by
   looking at the view — and why the `Propose budgets` button ended up floating
   between two callouts as the app's fourth distinct shape for "ask a model".

   THE HEADLINE IS SUBTRACTION AND NOTHING ELSE: income − budgeted. It used to
   be a four-tile strip ending in "Left over", which was income − budgeted −
   AN ESTIMATE of what the unbudgeted categories typically cost. That estimate
   is the honest number for "can I afford this", and it is still on the page —
   but as a headline it made the screen feel like something was being decided
   for you, because the reader could not get from the tiles either side of it to
   the figure by subtracting. A number you cannot check is a number you do not
   trust, whatever its provenance.
--------------------------------------------------------------------------- */

export function ProposeBudgets({ summary, aiConnected }: { summary: BudgetSummary; aiConnected: boolean }) {
  const [pending, start] = useTransition();
  const [plan, setPlan] = useState<
    { headline: string; checked: CheckedBudget[]; planFlags: string[]; model: string } | null
  >(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /* THE TYPED TEXT, NOT A NUMBER. The cell was `type="number"`, which refuses a
     German "1.234,56", and `Number("")` turned a cleared cell into a €0 budget
     — a removal — with nothing on screen saying so. Text through `NumberInput`,
     read by the app's own parser when the reader accepts. */
  const [chosen, setChosen] = useState<Record<string, string>>({});
  /* ACCEPTED ROW BY ROW, which the promise above always said and the buttons
     never did: they offered all, or all the unflagged, and nothing between.
     A row the validator flagged starts unticked, which keeps the old safe
     default one tick away. */
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const refresh = useRefresh();

  const cur = summary.currency;

  const propose = () => start(async () => {
    setMsg(null);
    const r = await aiProposeBudgets();
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    setPlan({ headline: r.headline, checked: r.checked, planFlags: r.planFlags, model: r.model });
    setChosen(Object.fromEntries(r.checked.map((c) => [c.categoryId, String(c.proposed)])));
    setPicked(Object.fromEntries(r.checked.map((c) => [c.categoryId, c.flags.length === 0])));
  });

  const valueOf = (c: CheckedBudget): number | null => {
    const raw = chosen[c.categoryId];
    return raw === undefined ? c.proposed : amountOf(raw);
  };

  const accept = (rows: CheckedBudget[]) => start(async () => {
    const unreadable = rows.filter((c) => { const v = valueOf(c); return v === null || v < 0; });
    if (unreadable.length > 0) {
      setMsg({ ok: false, text: `Not an amount for ${unreadable.map((c) => c.name).join(", ")}. Fix it, or untick the row.` });
      return;
    }
    const r = await acceptBudgets(rows.map((c) => ({ categoryId: c.categoryId, monthly: valueOf(c)! })));
    setMsg({ ok: r.ok, text: r.message });
    /* The accepted budgets are rows in the table above and terms of the hero; without
       the refresh both kept the plan from before the accept (lib/use-refresh.ts). */
    if (r.ok) { setPlan(null); refresh(); }
  });

  const ticked = plan ? plan.checked.filter((c) => picked[c.categoryId]) : [];

  return (
    <Assist
      title="What a model would budget"
      promise="It reads what each category typically costs and suggests a figure against it. Nothing is saved until you tick the rows you want and accept them."
      connected={aiConnected}
      action={plan ? undefined : { label: "Propose", onClick: propose, pending }}
    >
      {plan && (
        <div className="flex flex-col gap-3 rounded-xl bg-surface-2 p-3.5">
          <p className="text-[13px] leading-relaxed"><WithAmounts text={plan.headline} /></p>

          {plan.planFlags.map((f) => (
            /* THE WORDS IN INK, THE AMBER ON THE ICON. Amber text on this surface is
               about 2:1, so a warning about the plan was the least legible line in
               the panel. */
            <p key={f} className="flex items-start gap-1.5 text-[12px]">
              <AlertTriangle className="mt-0.5 size-3 shrink-0 text-[var(--chart-4)]" aria-hidden /> <WithAmounts text={f} />
            </p>
          ))}

          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-left text-[11px] text-muted-foreground">
                <th className="w-6 py-1.5 font-medium"><span className="sr-only">Accept</span></th>
                <th className="py-1.5 font-medium">Category</th>
                <th className="py-1.5 text-right font-medium">Typical</th>
                <th className="py-1.5 text-right font-medium">Proposed</th>
                <th className="py-1.5 pl-3 font-medium">Why</th>
              </tr>
            </thead>
            <tbody>
              {plan.checked.map((c) => {
                const value = valueOf(c);
                const delta = value == null ? 0 : value - c.baseline;
                return (
                  <tr key={c.categoryId} className="border-b border-border/50 align-top">
                    <td className="py-2 pr-2">
                      <input
                        type="checkbox" className="size-3.5" disabled={pending}
                        checked={picked[c.categoryId] ?? false}
                        aria-label={`Accept the budget for ${c.name}`}
                        onChange={(e) => setPicked((p) => ({ ...p, [c.categoryId]: e.target.checked }))}
                      />
                    </td>
                    {/* Indented for the same reason the Budget table indents:
                        this figure is spent inside the row above it, and the
                        total below does not add it a second time. */}
                    <td className="py-1.5 pr-2" style={c.withinId ? { paddingLeft: "1.25rem" } : undefined}>
                      {c.name}
                    </td>
                    {/* The deterministic baseline, always beside the proposal. */}
                    <td className="py-1.5 pr-2 text-right tabular-nums text-muted-foreground">
                      <Money n={c.baseline} currency={cur} />
                    </td>
                    <td className="py-1.5 pr-2 text-right">
                      <NumberInput
                        value={chosen[c.categoryId] ?? String(c.proposed)} prefix={currencySymbol(cur)}
                        aria-label={`Proposed budget for ${c.name}`}
                        className="w-28 py-1 text-[12.5px]"
                        onValueChange={(v) => setChosen((p) => ({ ...p, [c.categoryId]: v }))}
                      />
                      {/* IN WORDS AND ONE TONE. A green "−" here and a red "+" in the
                          Budget table meant opposite things for the same direction;
                          this compares the proposal with the typical month, so it
                          says which way, and colour adds nothing. */}
                      {Math.abs(delta) >= 1 && (
                        <div className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">
                          <Money n={Math.abs(delta)} currency={cur} /> {delta < 0 ? "below" : "above"} typical
                        </div>
                      )}
                    </td>
                    <td className="py-1.5 pl-3 text-muted-foreground">
                      <WithAmounts text={c.reasoning} />
                      {c.flags.map((f) => (
                        <div key={f} className="mt-0.5 flex items-start gap-1 text-[12px] text-foreground">
                          <AlertTriangle className="mt-0.5 size-3 shrink-0 text-[var(--chart-4)]" aria-hidden />
                          <WithAmounts text={f} />
                        </div>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* A SUB-LIMIT IS NOT ADDED TO THE TOTAL, for the reason the Budget
              screen's own headline does not add it either: a Subcategory's
              figure is spent inside its parent's, so summing the column
              straight counts those euros twice and reports a plan as costing
              more than it does. `planFlags` above carries the case where the
              two genuinely disagree; this only declines to double-count. */}
          <p className="text-[11.5px] text-muted-foreground">
            Proposed total{" "}
            <strong className="text-foreground tabular-nums">
              <Money
                n={plan.checked
                  .filter((c) => !c.withinId || !(c.withinId in chosen))
                  .reduce((a, c) => a + (valueOf(c) ?? 0), 0)}
                currency={cur}
              />
            </strong>{" "}
            against <Money n={summary.expectedIncome} currency={cur} /> of income
            {plan.checked.some((c) => c.withinId) && <>
              {" · "}
              {plan.checked.filter((c) => c.withinId).length} of these are sub-limits counted
              inside their parent&rsquo;s rather than added to it
            </>}
            {" · "}{plan.model}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending || ticked.length === 0} onClick={() => accept(ticked)}>
              <Check className="size-3.5" />
              Accept {ticked.length} {ticked.length === 1 ? "budget" : "budgets"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPlan(null)} disabled={pending}>
              Discard
            </Button>
          </div>
        </div>
      )}

      {msg && (
        <p className={`text-[12px] ${msg.ok ? "text-[var(--pos)]" : "text-[var(--neg-text)]"}`}><WithAmounts text={msg.text} /></p>
      )}
    </Assist>
  );
}
