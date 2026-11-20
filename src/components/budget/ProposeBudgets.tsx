"use client";
import { useState, useTransition } from "react";
import { AlertTriangle, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Assist } from "@/components/ui/assist";
import { acceptBudgets, aiProposeBudgets } from "@/app/categories/budget-actions";
import type { BudgetSummary } from "@/lib/categories";
import type { CheckedBudget } from "@/lib/ai/validate";
import { Money, WithAmounts } from "@/components/ui/money";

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
  const [chosen, setChosen] = useState<Record<string, number>>({});

  const cur = summary.currency;

  const propose = () => start(async () => {
    setMsg(null);
    const r = await aiProposeBudgets();
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    setPlan({ headline: r.headline, checked: r.checked, planFlags: r.planFlags, model: r.model });
    setChosen(Object.fromEntries(r.checked.map((c) => [c.categoryId, c.proposed])));
  });

  const accept = (rows: CheckedBudget[]) => start(async () => {
    const r = await acceptBudgets(
      rows.map((c) => ({ categoryId: c.categoryId, monthly: chosen[c.categoryId] ?? c.proposed })),
    );
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) setPlan(null);
  });

  return (
    <Assist
      title="What a model would budget"
      promise="It reads what each category typically costs and suggests a figure against it. Nothing is saved until you accept it, row by row."
      connected={aiConnected}
      action={plan ? undefined : { label: "Propose", onClick: propose, pending }}
    >
      {plan && (
        <div className="flex flex-col gap-3 rounded-xl bg-surface-2 p-3.5">
          <p className="text-[13px] leading-relaxed"><WithAmounts text={plan.headline} /></p>

          {plan.planFlags.map((f) => (
            <p key={f} className="flex items-start gap-1.5 text-[12px] text-[var(--chart-4)]">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /> <WithAmounts text={f} />
            </p>
          ))}

          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-left text-[11px] text-muted-foreground">
                <th className="py-1.5 font-medium">Category</th>
                <th className="py-1.5 text-right font-medium">Typical</th>
                <th className="py-1.5 text-right font-medium">Proposed</th>
                <th className="py-1.5 pl-3 font-medium">Why</th>
              </tr>
            </thead>
            <tbody>
              {plan.checked.map((c) => {
                const value = chosen[c.categoryId] ?? c.proposed;
                const delta = value - c.baseline;
                return (
                  <tr key={c.categoryId} className="border-b border-border/50 align-top">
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
                      <input
                        type="number" min={0} step={10} value={value}
                        aria-label={`Proposed budget for ${c.name}`}
                        className="w-24 rounded-lg border border-border bg-background px-2 py-1 text-right text-[12.5px] tabular-nums"
                        onChange={(e) =>
                          setChosen((p) => ({ ...p, [c.categoryId]: Number(e.target.value) }))
                        }
                      />
                      {Math.abs(delta) >= 1 && (
                        <div className={`text-[10.5px] tabular-nums ${delta < 0 ? "text-[var(--pos)]" : "text-muted-foreground"}`}>
                          {delta < 0 ? "−" : "+"}<Money n={Math.abs(delta)} currency={cur} />
                        </div>
                      )}
                    </td>
                    <td className="py-1.5 pl-3 text-muted-foreground">
                      <WithAmounts text={c.reasoning} />
                      {c.flags.map((f) => (
                        <div key={f} className="text-[11px] text-[var(--chart-4)]"><WithAmounts text={f} /></div>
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
                  .reduce((a, c) => a + (chosen[c.categoryId] ?? c.proposed), 0)}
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
            <Button size="sm" onClick={() => accept(plan.checked)} disabled={pending}>
              <Check className="size-3.5" /> Accept all
            </Button>
            <Button size="sm" variant="secondary" disabled={pending}
              onClick={() => accept(plan.checked.filter((c) => !c.flags.length))}>
              Accept only the unflagged
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPlan(null)} disabled={pending}>
              Discard
            </Button>
          </div>
        </div>
      )}

      {msg && (
        <p className={`text-[12px] ${msg.ok ? "text-[var(--pos)]" : "text-destructive"}`}><WithAmounts text={msg.text} /></p>
      )}
    </Assist>
  );
}
