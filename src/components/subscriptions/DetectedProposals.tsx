"use client";
import { useState } from "react";
import { Check, Loader2, Radar, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { confirmProposals, detected, dismissProposals } from "@/app/subscriptions/actions";
import type { Candidate } from "@/lib/subscriptions/detect";
import { CYCLES } from "@/lib/subscriptions/cadence";
import { Money, WithAmounts } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/ui/logo";
import { brandDomain } from "@/lib/subscriptions/brands";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   What the history says you are paying for.

   NOTHING IS WRITTEN UNTIL A ROW IS TICKED, and the tick is the whole design.
   Detection is a claim about somebody's money — "you pay this every month" —
   and a claim that files itself is one the reader never gets to check. So each
   proposal shows the evidence it rests on: how many charges, how regular, over
   what period, and at what price. If the reader disagrees, the evidence is right
   there to disagree with.

   LOW CONFIDENCE IS NOT PRE-TICKED. Detection knows how strong its own case is —
   an annual cycle inferred from three renewals is a weaker claim than a monthly
   one from thirty charges — and pre-selecting the weak ones would launder that
   uncertainty into a confirmed list. The strong ones are ticked so the common
   case is one click.

   ENDED SERIES ARE KEPT APART. A long history contains every subscription the
   reader has ever had, and most of them are cancelled. Mixed into the live list
   they would be the loudest wrong answer on the page; in their own drawer they
   are occasionally the most interesting thing on it, because a subscription that
   silently stopped charging is usually a failed payment rather than a bargain.
--------------------------------------------------------------------------- */

const CONFIDENCE: Record<string, { label: string; tone: string }> = {
  high: { label: "clear pattern", tone: "text-[var(--pos)]" },
  medium: { label: "likely", tone: "text-muted-foreground" },
  low: { label: "thin evidence", tone: "text-[var(--chart-4)]" },
};

export function DetectedProposals({ onDone }: { onDone: (message: string) => void }) {
  /* Not `useTransition`: `onDone` refreshes the page, and `router.refresh()`
     inside a transition keeps that transition pending until the new server tree
     arrives — so the button stays disabled long after the work is done. See the
     note in SubscriptionDialog. */
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ active: Candidate[]; ended: Candidate[] } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [showEnded, setShowEnded] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const scan = async () => {
    setMessage(null);
    setPending(true);
    const r = await detected();
    setResult({ active: r.active, ended: r.ended });
    // The strong cases only. See the note above.
    setChosen(new Set(r.active.filter((c) => c.confidence !== "low").map((c) => c.key)));
    setPending(false);
  };

  const act = async (which: "confirm" | "dismiss") => {
    const all = [...(result?.active ?? []), ...(result?.ended ?? [])];
    const picks = all.filter((c) => chosen.has(c.key));
    if (!picks.length) return;
    setPending(true);
    const r = which === "confirm" ? await confirmProposals(picks) : await dismissProposals(picks);
    setPending(false);
    setMessage({ ok: r.ok, text: r.message });
    if (r.ok) { setResult(null); setChosen(new Set()); onDone(r.message); }
  };

  const toggle = (key: string) => setChosen((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const picked = chosen.size;
  const shown = [...(result?.active ?? []), ...(showEnded ? result?.ended ?? [] : [])];

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Radar className="size-4 shrink-0 text-[var(--brand)]" aria-hidden />
        <span className="text-[13px] font-semibold">Find them in my history</span>
        {result && <Badge variant="outline">{result.active.length} found</Badge>}
        <Button size="sm" variant="outline" className="ml-auto" disabled={pending} onClick={scan}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Radar className="size-3.5" />}
          {pending ? "Scanning…" : result ? "Scan again" : "Scan"}
        </Button>
      </div>

      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        Looks for the same payee charging a similar amount on a regular calendar cycle. Transfers
        between your own accounts and anything that buys an investment are left out — a monthly
        savings plan is the most regular thing in any history and it is not a subscription.
        Nothing is added until you tick it.
      </p>

      {message && (
        <p className={cn("text-[12.5px]", message.ok ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
          <WithAmounts text={message.text} />
        </p>
      )}

      {result && !result.active.length && !result.ended.length && (
        <Callout>
          No recurring charges found that are not already listed. If you know one is missing, its
          charges may be irregular enough to fall below the bar — add it by hand and attach the
          charges yourself.
        </Callout>
      )}

      {shown.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-muted-foreground">
              <input
                type="checkbox" className="size-3.5 accent-[var(--brand)]"
                checked={picked === shown.length && picked > 0}
                onChange={(e) => setChosen(e.target.checked ? new Set(shown.map((c) => c.key)) : new Set())}
              />
              Select all shown
            </label>
            <span className="text-[11.5px] text-muted-foreground">
              {picked} of {shown.length} ticked
            </span>
          </div>

          <ul className="flex flex-col">
            {shown.map((c) => {
              const on = chosen.has(c.key);
              const conf = CONFIDENCE[c.confidence]!;
              const spec = CYCLES[c.rhythm.cycle];
              return (
                <li key={c.key} className="border-b border-border/40 last:border-0">
                  <label className={cn(
                    "flex cursor-pointer gap-2.5 py-2.5 transition-opacity",
                    on ? "opacity-100" : "opacity-45",
                  )}>
                    <input
                      type="checkbox" checked={on} onChange={() => toggle(c.key)}
                      className="mt-1 size-3.5 shrink-0 accent-[var(--brand)]"
                      aria-label={`Add ${c.name}`}
                    />
                    <Logo name={c.name} domain={c.domain ?? brandDomain(c.name)} size={24} className="mt-0.5" />

                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
                        <span className="truncate font-medium">{c.name}</span>
                        <span className="tnum"><Money n={c.amount} currency={c.currency} decimals /></span>
                        <span className="text-muted-foreground">{spec.label.toLowerCase()}</span>
                        {c.status === "ended" && <Badge variant="secondary">stopped</Badge>}
                        <span className="ml-auto tnum font-medium">
                          <Money n={c.amount * spec.perYear} currency={c.currency} />/yr
                        </span>
                      </span>

                      {/* THE EVIDENCE. A claim about someone's money should
                          arrive with what it rests on. */}
                      <span className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] leading-snug text-muted-foreground">
                        <span className={conf.tone}>{conf.label}</span>
                        <span>·</span>
                        <span>
                          {c.rhythm.charges} charges, <Dt iso={c.first} /> to <Dt iso={c.last} />
                          {c.rhythm.skips > 0 && `, ${c.rhythm.skips} missed`}
                        </span>
                        {c.priceHistory.length > 1 && (
                          <>
                            <span>·</span>
                            <span className="text-[var(--chart-4)]">
                              was <Money n={c.priceHistory.at(-2)!.amount} currency={c.currency} decimals />
                            </span>
                          </>
                        )}
                        {c.billedIn && (
                          <>
                            <span>·</span>
                            {/* Worth saying: this is why the euro figure moves. */}
                            <span>billed <WithAmounts text={`${c.billedIn.amount} ${c.billedIn.currency}`} /></span>
                          </>
                        )}
                        <span>·</span>
                        <span><Money n={c.lifetimePaid} currency={c.currency} /> paid so far</span>
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          {result && result.ended.length > 0 && (
            <button
              type="button"
              onClick={() => setShowEnded((v) => !v)}
              className="self-start text-[11.5px] text-muted-foreground underline underline-offset-2"
            >
              {showEnded ? "Hide" : "Show"} {result.ended.length} that appear to have stopped
            </button>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button size="sm" disabled={pending || !picked} onClick={() => act("confirm")}>
              <Check className="size-3.5" /> Add {picked || ""}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending || !picked} onClick={() => act("dismiss")}>
              <X className="size-3.5" /> Not a subscription
            </Button>
            <span className="text-[11.5px] text-muted-foreground">
              Dismissing is remembered, so it will not be suggested again.
            </span>
          </div>
        </>
      )}
    </div>
  );
}
