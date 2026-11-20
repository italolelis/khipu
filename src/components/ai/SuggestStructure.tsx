"use client";
import { useState, useTransition } from "react";
import { Check, CornerDownRight, Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { acceptStructure, suggestStructure } from "@/app/ai/actions";
import type { CheckedStructure } from "@/lib/ai/validate";
import { bucketColor, bucketLabel } from "@/lib/buckets";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Structure the model suggested, before any of it is real.

   THE THIRD AI PANEL ON THIS SCREEN, AND IT ANSWERS A DIFFERENT QUESTION FROM
   THE OTHER TWO. Rules are for a merchant that will recur; filing is for the
   one-offs. This one does not touch a Transaction at all — it proposes that
   some Categories belong together, which is the kind of thing a reader notices
   two years in and never gets round to.

   WHY A MODEL IS ALLOWED TO PROPOSE IT. AGENTS.md § Non-negotiables draws the
   line at ASSIGNMENT: a Category the model puts on a Transaction makes an
   aggregate nobody can reproduce. A grouping assigns nothing. The one
   thing it could change is a Bucket — a Subcategory inherits its parent's — and
   that would restate every past month, so a grouping whose Categories do not
   already share one Bucket never reaches this component. That is why the panel
   can say "no transaction changes bucket" as a fact rather than a hope.

   AND IT SAYS IT, ON EVERY PROPOSAL. The claim is the entire safety argument,
   and a reader who cannot see it cannot weigh the offer. The Categories that
   would move are named with the weight of history behind each, because "Coffee
   moves" and "Coffee, and the 128 transactions filed under it, move" are
   different offers and only one of them is what is happening.

   NOTHING IS WRITTEN UNTIL A ROW IS TICKED AND THE BUTTON IS PRESSED. Closing
   the panel is declining, and declining is the absence of a call rather than a
   code path of its own.
--------------------------------------------------------------------------- */

const CONF: Record<string, { label: string; tone: string }> = {
  high: { label: "confident", tone: "text-[var(--pos)]" },
  medium: { label: "likely", tone: "text-muted-foreground" },
  low: { label: "unsure", tone: "text-[var(--chart-4)]" },
};

const list = (xs: string[]): string =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/**
 * The proposals themselves.
 *
 * SPLIT OUT SO IT CAN BE RENDERED FROM A FIXTURE. The panel around it only
 * exists after a network call, and "the reader sees what a proposal would do"
 * is a claim about markup — so the markup has to be reachable without one.
 */
export function StructurePreview({
  proposals, chosen, flags, onToggle,
}: {
  proposals: CheckedStructure[];
  chosen: Set<number>;
  flags: string[];
  onToggle?: (i: number) => void;
}) {
  return (
    <>
      <ul className="flex flex-col">
        {proposals.map((p, i) => {
          const on = chosen.has(i);
          const conf = CONF[p.confidence]!;
          /* Everything in the proposal, named, so the safety line is about the
             thing on screen rather than a general reassurance. */
          const everything = list([
            ...p.moving.map((m) => m.name), ...p.creating, p.parent.name,
          ]);
          return (
            <li
              key={`${p.parent.name}-${i}`}
              data-slot="structure-proposal"
              data-parent-new={p.parent.id === null ? "true" : "false"}
              data-bucket={p.bucket}
              className="border-b border-border/40 last:border-0"
            >
              <label
                className={cn(
                  "flex cursor-pointer gap-2.5 py-2 transition-opacity",
                  on ? "opacity-100" : "opacity-45",
                )}
              >
                <input
                  type="checkbox" checked={on} onChange={() => onToggle?.(i)}
                  className="mt-0.5 size-3.5 shrink-0 accent-[var(--brand)]"
                  aria-label={`Group under ${p.parent.name}`}
                />

                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px]">
                    <span
                      aria-hidden className="size-2 shrink-0 rounded-[2px]"
                      style={{ background: bucketColor(p.bucket) }}
                    />
                    <span className="truncate font-medium">{p.parent.name}</span>
                    <Badge variant="outline" className="font-normal">
                      {p.parent.id === null ? "new parent category" : "existing parent"}
                    </Badge>
                    <span className="text-[11px] text-muted-foreground">
                      {bucketLabel(p.bucket)}
                    </span>
                  </span>

                  {p.moving.length > 0 && (
                    <span
                      data-slot="structure-moving"
                      className="flex items-baseline gap-1.5 text-[11.5px] leading-snug text-muted-foreground"
                    >
                      <CornerDownRight className="size-3 shrink-0 translate-y-0.5" aria-hidden />
                      <span>
                        Moves under it:{" "}
                        {p.moving.map((m, j) => (
                          <span key={m.id}>
                            {j > 0 && ", "}
                            <span className="text-foreground">{m.name}</span>{" "}
                            <span className="tnum">
                              ({m.transactions.toLocaleString()} transaction
                              {m.transactions === 1 ? "" : "s"})
                            </span>
                          </span>
                        ))}
                      </span>
                    </span>
                  )}

                  {p.creating.length > 0 && (
                    <span
                      data-slot="structure-creating"
                      className="flex items-baseline gap-1.5 text-[11.5px] leading-snug text-muted-foreground"
                    >
                      <CornerDownRight className="size-3 shrink-0 translate-y-0.5" aria-hidden />
                      <span>
                        New and empty under it:{" "}
                        <span className="text-foreground">{list(p.creating)}</span>
                      </span>
                    </span>
                  )}

                  {/* The whole safety argument, on the proposal it is about. */}
                  <span
                    data-slot="structure-safety"
                    className="text-[11px] leading-snug text-muted-foreground/80"
                  >
                    No transaction changes bucket — {everything}{" "}
                    {p.moving.length + p.creating.length === 0 ? "is" : "are"} already{" "}
                    {bucketLabel(p.bucket).toLowerCase()}.
                  </span>

                  <span className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] leading-snug text-muted-foreground">
                    <span className={conf.tone}>{conf.label}</span>
                    <span>·</span>
                    <span className="min-w-0">{p.reasoning}</span>
                  </span>

                  {p.flags.map((f) => (
                    <span key={f} className="text-[11px] leading-snug text-[var(--chart-4)]">
                      {f}
                    </span>
                  ))}
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      {/* WHAT WAS REFUSED IS SHOWN. A reader who watched the model suggest
          something obvious and then saw nothing concludes the feature is
          broken; the refusal, in a sentence, is the answer. */}
      {flags.map((f) => (
        <p key={f} className="text-[11.5px] leading-relaxed text-[var(--chart-4)]">{f}</p>
      ))}
    </>
  );
}

export function SuggestStructure({ categories }: { categories: number }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<CheckedStructure[] | null>(null);
  const [flags, setFlags] = useState<string[]>([]);
  const [meta, setMeta] = useState<{ model: string; cost: number } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());

  /* A grouping over one category is not a grouping. */
  if (categories < 2) return null;

  const run = () => start(async () => {
    setMsg(null);
    const r = await suggestStructure();
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    setResult(r.proposals);
    setFlags(r.flags);
    setMeta({ model: r.model, cost: r.cost });
    // Pre-tick what the model was sure about; leave the rest to be read.
    setChosen(new Set(r.proposals.map((p, i) => (p.confidence === "high" ? i : -1))
      .filter((i) => i >= 0)));
  });

  const accept = () => start(async () => {
    const picks = (result ?? [])
      .filter((_, i) => chosen.has(i))
      /* NAMES, NOT IDS AND NOT THE BUCKET. The server re-resolves them against
         the tree as it is at that moment and re-runs the same validator, so a
         panel left open while the categories screen was used elsewhere cannot
         post a grouping that has stopped being legal. */
      .map((p) => ({
        parent: p.parent.name,
        children: [...p.moving.map((m) => m.name), ...p.creating],
      }));
    const r = await acceptStructure(picks);
    setMsg({ ok: r.ok, text: r.message });
    setFlags(r.refused);
    if (r.ok) { setResult(null); setChosen(new Set()); }
  });

  const toggle = (i: number) => setChosen((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Sparkles className="size-4 shrink-0 text-[var(--chart-7)]" aria-hidden />
        <span className="text-[13px] font-semibold">Group what belongs together</span>
        {result && <Badge variant="outline">{result.length} proposals</Badge>}
        <Button size="sm" variant="outline" className="ml-auto" disabled={pending} onClick={run}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          {result ? "Ask again" : "Suggest structure"}
        </Button>
      </div>

      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        A subcategory under a category you already have, or a new parent over several of them.
        It can only group categories that are already in the same bucket, so accepting one never
        changes what a past transaction counts as. Only category and merchant names are sent.
      </p>

      {msg && (
        <p className={cn("text-[12.5px]", msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
          {msg.text}
        </p>
      )}

      {result && result.length === 0 && (
        <Callout variant="warn">
          Nothing worth grouping. That is a perfectly good answer — most categories never have a
          child, and a grouping you would not have made yourself is not worth the rearrangement.
        </Callout>
      )}

      {result && result.length > 0 && (
        <>
          <StructurePreview
            proposals={result} chosen={chosen} flags={flags} onToggle={toggle}
          />

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button size="sm" disabled={pending || !chosen.size} onClick={accept}>
              <Check className="size-3.5" />
              Accept {chosen.size} grouping{chosen.size === 1 ? "" : "s"}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setResult(null)}>
              Discard
            </Button>
            <span className="text-[11.5px] text-muted-foreground">
              {meta?.model}{meta && <> · <span data-privacy-exempt="ai-spend">${meta.cost.toFixed(4)}</span></>}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
