"use client";
import { useState, useTransition } from "react";
import { ArrowRight, Check, Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { acceptCategories, suggestCategories, type CategorySuggestion } from "@/app/ai/actions";
import { bucketColor } from "@/lib/buckets";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   File the stragglers.

   THE RULES FLOW AND THIS ONE ANSWER DIFFERENT QUESTIONS. A rule is for a
   merchant you will see again — write it once and it keeps working. This is
   for the rows that will never recur, where a rule each is a ruleset nobody
   can read.

   TWO LINES PER SUGGESTION, NOT FIVE COLUMNS. The first cut was a table:
   checkbox, merchant, count, category, reason. At twenty rows the category
   column wrapped onto two lines, the reason column ran to the window edge, and
   every row was a different height — so the eye had nothing to run down. The
   decision is "merchant → category", and that now sits on one line at one
   weight, with the model's reason underneath in the place a caption goes.

   AN UNTICKED ROW IS DIMMED. What will happen when the button is pressed
   should be visible without reading a single checkbox, and a wall of identical
   rows where the only difference is a 13px control is not that.

   NOTHING IS WRITTEN UNTIL A ROW IS ACCEPTED. A category is a claim about
   someone's money that then appears in their spending report as a fact, so the
   merchant, the count and the reason are all on screen before the button does
   anything.
--------------------------------------------------------------------------- */

const CONF: Record<string, { label: string; tone: string }> = {
  high: { label: "confident", tone: "text-[var(--pos)]" },
  medium: { label: "likely", tone: "text-muted-foreground" },
  low: { label: "unsure", tone: "text-[var(--chart-4)]" },
};

export function SuggestCategories({ uncategorised }: { uncategorised: number }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<CategorySuggestion[] | null>(null);
  const [meta, setMeta] = useState<{ model: string; warnings: string[] } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  if (!uncategorised) return null;

  const run = () => start(async () => {
    setMsg(null);
    const r = await suggestCategories();
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    setResult(r.suggestions);
    setMeta({ model: r.model, warnings: r.warnings });
    // Pre-tick what the model was sure about; leave the rest to be read.
    setChosen(new Set(r.suggestions.filter((x) => x.confidence !== "low").map((x) => x.merchant)));
  });

  const accept = (picks: CategorySuggestion[]) => start(async () => {
    const r = await acceptCategories(
      picks.map((p) => ({ merchant: p.merchant, categoryId: p.categoryId })),
    );
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) { setResult(null); setChosen(new Set()); }
  });

  const toggle = (merchant: string) => setChosen((prev) => {
    const next = new Set(prev);
    if (next.has(merchant)) next.delete(merchant); else next.add(merchant);
    return next;
  });

  const picked = (result ?? []).filter((x) => chosen.has(x.merchant));
  const rows = picked.reduce((n, x) => n + x.count, 0);
  const unsure = (result ?? []).filter((x) => x.confidence === "low").length;

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Sparkles className="size-4 shrink-0 text-[var(--chart-7)]" aria-hidden />
        <span className="text-[13px] font-semibold">File what is left</span>
        {result && <Badge variant="outline">{result.length} suggestions</Badge>}
        <Button size="sm" variant="outline" className="ml-auto" disabled={pending} onClick={run}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          {result ? "Ask again" : "Suggest categories"}
        </Button>
      </div>

      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        For the merchants that will not recur, where a rule each would be a ruleset nobody can
        read. It picks from the categories you already have and never invents one — and as with
        rules, only merchant names are sent.
      </p>

      {msg && (
        <p className={cn("text-[12.5px]", msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
          {msg.text}
        </p>
      )}

      {result && result.length === 0 && (
        <Callout variant="warn">
          Nothing could be filed into the categories you have. Usually that means what is left is
          transfers, or needs a category that does not exist yet.
        </Callout>
      )}

      {result && result.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-3 border-t border-border pt-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-muted-foreground">
              <input
                type="checkbox" className="size-3.5 accent-[var(--brand)]"
                checked={chosen.size === result.length}
                onChange={(e) => setChosen(e.target.checked
                  ? new Set(result.map((x) => x.merchant)) : new Set())}
              />
              Select all
            </label>
            <span className="text-[11.5px] text-muted-foreground">
              {chosen.size} of {result.length} · {rows.toLocaleString()} transactions
            </span>
          </div>

          <ul className="flex flex-col">
            {result.map((x) => {
              const on = chosen.has(x.merchant);
              const conf = CONF[x.confidence]!;
              return (
                <li key={x.merchant} className="border-b border-border/40 last:border-0">
                  <label
                    className={cn(
                      "flex cursor-pointer gap-2.5 py-2 transition-opacity",
                      // The dimming IS the summary: what will happen is legible
                      // without reading a single control.
                      on ? "opacity-100" : "opacity-45",
                    )}
                  >
                    <input
                      type="checkbox" checked={on} onChange={() => toggle(x.merchant)}
                      className="mt-0.5 size-3.5 shrink-0 accent-[var(--brand)]"
                      aria-label={`File ${x.merchant} as ${x.categoryName}`}
                    />

                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      {/* The decision, on one line and at one weight. */}
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px]">
                        <span className="truncate font-medium">{x.merchant}</span>
                        <span className="tnum text-[11px] text-muted-foreground">
                          {x.count}×
                        </span>
                        <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            aria-hidden className="size-2 shrink-0 rounded-[2px]"
                            style={{ background: bucketColor(x.bucket) }}
                          />
                          {x.categoryName}
                        </span>
                      </span>

                      {/* Why, where a caption goes — not competing in a column. */}
                      <span className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] leading-snug text-muted-foreground">
                        <span className={conf.tone}>{conf.label}</span>
                        <span>·</span>
                        <span className="min-w-0">{x.reasoning}</span>
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          {meta?.warnings.map((w) => (
            <p key={w} className="text-[11.5px] text-[var(--chart-4)]">{w}</p>
          ))}

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button size="sm" disabled={pending || !picked.length} onClick={() => accept(picked)}>
              <Check className="size-3.5" />
              File {rows.toLocaleString()} transaction{rows === 1 ? "" : "s"}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setResult(null)}>
              Discard
            </Button>
            <span className="text-[11.5px] text-muted-foreground">
              {unsure > 0 && <>{unsure} left unticked as unsure · </>}
              {meta?.model}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
