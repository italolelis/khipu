"use client";
import { useState, useTransition } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { acceptProposals, suggestRules } from "@/app/ai/actions";
import type { RuleProposal } from "@/lib/ai/tasks";
import type { Verdict } from "@/lib/ai/validate";
import { cn } from "@/lib/utils";

const CONF: Record<string, string> = {
  high: "var(--pos)", medium: "var(--chart-4)", low: "var(--neg)",
};

/**
 * Ask the model for rules, then review before anything is written.
 *
 * Nothing is applied automatically — low-confidence proposals start unchecked,
 * because a wrong rule is worse than no rule: it silently hides a transaction
 * in the wrong bucket instead of leaving it visibly uncategorised.
 */
export function SuggestRules({ uncategorised }: { uncategorised: number }) {
  const [pending, start] = useTransition();
  const [proposals, setProposals] = useState<RuleProposal[] | null>(null);
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [meta, setMeta] = useState<{ model: string; cost: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const ask = () => start(async () => {
    setError(null); setDone(null);
    const r = await suggestRules();
    if (!r.ok) { setError(r.message); return; }
    setProposals(r.proposals);
    setVerdicts(r.verdicts);
    setMeta({ model: r.model, cost: r.cost });
    // Pre-select only what the model is confident about AND the corpus check passed.
    setChosen(new Set(r.proposals
      .map((p, i) => (p.confidence === "high" && r.verdicts[i]?.ok ? i : -1)).filter((i) => i >= 0)));
  });

  const apply = () => start(async () => {
    const picked = proposals!.filter((_, i) => chosen.has(i));
    const r = await acceptProposals(picked);
    if (!r.ok) { setError(r.message); return; }
    setDone(r.message); setProposals(null); setMeta(null);
  });

  if (uncategorised === 0 && !proposals && !done) return null;

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Sparkles className="size-4 shrink-0 text-[var(--chart-7)]" aria-hidden />
        <span className="text-[13px] font-semibold">Suggest rules</span>
        {uncategorised > 0 && <Badge variant="outline">{uncategorised} uncategorised</Badge>}
        <Button size="sm" variant="outline" className="ml-auto" disabled={pending} onClick={ask}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          {proposals ? "Ask again" : "Ask the model"}
        </Button>
      </div>

      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        Only merchant names are sent — no amounts, dates, balances or account identifiers.
        The model proposes patterns; you approve them; a deterministic rule does the work from
        then on, so the numbers stay reproducible.
      </p>

      {error && <p className="text-[12.5px] text-[var(--neg)]">{error}</p>}
      {done && <p className="text-[12.5px] text-[var(--pos)]">{done}</p>}

      {proposals && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-[11.5px] text-muted-foreground">
            <span>{proposals.length} proposals</span>
            {meta && <span>· {meta.model}</span>}
            {meta && <span>· <span data-privacy-exempt="ai-spend">${meta.cost.toFixed(4)}</span></span>}
            <button className="underline" onClick={() => setChosen(new Set(proposals.map((_, i) => i)))}>all</button>
            <button className="underline" onClick={() => setChosen(new Set())}>none</button>
          </div>

          <ul className="flex flex-col gap-1.5">
            {proposals.map((p, i) => (
              <li key={`${p.pattern}-${i}`}>
                <label className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors",
                  chosen.has(i) ? "bg-surface-2" : "hover:bg-surface-2/60",
                )}>
                  <input
                    type="checkbox" checked={chosen.has(i)} className="mt-1"
                    onChange={(e) => setChosen((prev) => {
                      const n = new Set(prev);
                      if (e.target.checked) n.add(i); else n.delete(i);
                      return n;
                    })}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                      <code className="rounded bg-background px-1.5 py-0.5 font-mono text-[11.5px]">{p.pattern}</code>
                      <span className="text-muted-foreground">→</span>
                      <span className="font-semibold">{p.category}</span>
                      <Badge variant="outline" className="font-normal">{p.bucket}</Badge>
                      <span className="text-[11px] font-medium" style={{ color: CONF[p.confidence] }}>
                        {p.confidence}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">{p.reasoning}</p>
                    {verdicts[i] && (
                      <p className={cn("mt-0.5 text-[11px]",
                        verdicts[i]!.ok ? "text-muted-foreground/70" : "text-[var(--chart-4)] font-medium")}>
                        {verdicts[i]!.ok ? "✓ " : "⚠ "}{verdicts[i]!.reason}
                      </p>
                    )}
                    {p.matches.length > 0 && (
                      <p className="mt-0.5 truncate text-[10.5px] text-muted-foreground/70">
                        covers: {p.matches.slice(0, 4).join(" · ")}
                        {p.matches.length > 4 && ` +${p.matches.length - 4}`}
                      </p>
                    )}
                  </div>
                </label>
              </li>
            ))}
          </ul>

          <div className="flex items-center gap-3 border-t border-border pt-3">
            <Button size="sm" disabled={pending || chosen.size === 0} onClick={apply}>
              {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Apply {chosen.size} rule{chosen.size === 1 ? "" : "s"}
            </Button>
            <span className="text-[11.5px] text-muted-foreground">
              Applies to all history. Manual categories are left untouched.
            </span>
          </div>
        </>
      )}
    </div>
  );
}
