"use client";
import { useState } from "react";
import { Check, X, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { Money, WithAmounts } from "@/components/ui/money";
import type { CostProposal } from "@/lib/property/detect";
import type { DismissedProposal } from "@/lib/property";
import { acceptProposal, dismissProposal, restoreProposal } from "@/app/property/actions";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   Charges the pack recognised, offered one at a time.

   A SECTION, NOT AN ASSIST, and that is a rule rather than a preference. Nothing
   here calls a model: it is substring matching against statutory names the
   jurisdiction pack carries. `Assist` is the page's one AI affordance and it is
   reserved for the valuation; spending it on deterministic matching would both
   break the one-per-page rule and tell the reader something untrue about where
   these figures came from.

   IT SHOWS THE EVIDENCE, NOT THE VERDICT. Every row names the word that matched
   and where it matched it, because a proposal the reader cannot check is one
   they have to either trust or ignore. "Grunderwerbsteuer appeared in the payee"
   is checkable in a second; "this is a transfer tax" is not.

   AND IT ADMITS WHEN IT IS UNSURE. Where more than one kind matched, the reader
   picks rather than the app guessing. Why that case exists at all, and why
   guessing would be wrong in the direction that flatters the asset, is argued
   once in `lib/property/detect`.

   NOTHING IS WRITTEN UNTIL A BUTTON IS PRESSED, including by looking at this
   page. Detecting is a read.
--------------------------------------------------------------------------- */

/* A LIST THAT GROWS WITH THE STATEMENTS IS BOUNDED (AGENTS.md: a surface with no page
   size has your data's length). Found by walking every tab of a record, which the
   page-contract loop could not reach until readings became routes: this one card was
   2,293px of a 4.5-screen Costs tab. Five is a first look; the rest is one press away
   and the badge already says how many there are. */
const SHOWN = 5;

export function CostProposals({
  propertyId, currency, proposals, dismissed, onDone,
}: {
  propertyId: number;
  currency: string;
  proposals: CostProposal[];
  dismissed: DismissedProposal[];
  onDone: (message: string) => void;
}) {
  /* Not `useTransition`: `onDone` refreshes the page, and `router.refresh()`
     inside a transition keeps it pending after the work is done. */
  const [pending, setPending] = useState<string | null>(null);
  /* Which kind each row will be accepted as. Seeded from the best guess, and
     only ever visible where there was more than one reading. */
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [showDismissed, setShowDismissed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  if (!proposals.length && !dismissed.length) return null;

  const run = async (key: string, fn: () => Promise<{ ok: boolean; message: string }>) => {
    setPending(key);
    const r = await fn();
    setPending(null);
    onDone(r.message);
  };

  return (
    <Section
      title="Charges that look like costs of this property"
      description={
        "Matched against this country's own statutory names — Grunderwerbsteuer, not \"transfer "
        + "tax\". Nothing is written until you accept a row, and a charge another property has "
        + "already taken is never offered here."
      }
      badges={proposals.length > 0 && <Badge variant="outline">{proposals.length}</Badge>}
      actions={dismissed.length > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setShowDismissed((v) => !v)}>
          {showDismissed ? "Hide" : `Dismissed (${dismissed.length})`}
        </Button>
      )}
    >
      {(showAll ? proposals : proposals.slice(0, SHOWN)).map((p) => {
        const chosen = kinds[p.key] ?? p.best.kind;
        const options = [p.best, ...p.alternatives];
        return (
          <div
            key={p.key}
            className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-border pb-3 last:border-0 last:pb-0"
          >
            <div className="min-w-0 flex-1">
              {/* The bank's own text: amounts inside it are still amounts and must blur too. */}
              <p className="text-[13px] font-medium"><WithAmounts text={p.description || "(no description)"} verbatim /></p>
              <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                <Dt iso={p.date} /> · <Money n={p.amount} currency={p.currency ?? currency} /> · matched{" "}
                <span className="font-medium text-foreground">&ldquo;{p.best.matched}&rdquo;</span>
                {" "}in the {p.best.matchedIn === "counterparty" ? "payee" : "description"}
              </p>

              {options.length > 1 ? (
                <p className="mt-1.5 text-[11.5px] text-[var(--warn)]">
                  This names more than one thing, and they count differently. Pick one:
                </p>
              ) : (
                <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                  {/* A DOT, NOT A DASH. Several local names contain an em-dash of
                      their own — "Grundbuch — Eigentumsumschreibung" — so joining
                      with another one produced "Grundbuch — Eigentumsumschreibung
                      — Registration — transfer of title", which no reader can
                      parse into two names. */}
                  {p.best.localName} · {p.best.label}
                </p>
              )}

              {options.length > 1 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {options.map((o) => (
                    <button
                      key={o.kind}
                      type="button"
                      onClick={() => setKinds((k) => ({ ...k, [p.key]: o.kind }))}
                      aria-pressed={chosen === o.kind}
                      className={`cursor-pointer rounded-md border px-2 py-1 text-[11.5px] ${
                        chosen === o.kind
                          ? "border-[var(--brand)] text-foreground"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      {o.localName} <span className="opacity-70">({o.matched})</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex shrink-0 gap-1.5">
              <Button
                size="sm" variant="outline" disabled={pending !== null}
                onClick={() => run(p.key, () => acceptProposal(propertyId, p.key, chosen))}
              >
                <Check className="size-3.5" />
                Record
              </Button>
              <Button
                size="sm" variant="ghost" disabled={pending !== null}
                aria-label={`Dismiss ${p.description}`}
                onClick={() => run(p.key, () => dismissProposal(propertyId, p.key))}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
        );
      })}

      {proposals.length > SHOWN && (
        <Button
          variant="ghost" size="sm" className="self-start"
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? `Show the first ${SHOWN}` : `Show all ${proposals.length}`}
        </Button>
      )}

      {proposals.length === 0 && (
        <p className="text-[12px] text-muted-foreground">
          Nothing left to look at. Everything the pack recognised has been recorded or dismissed.
        </p>
      )}

      {showDismissed && (
        <div className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2.5">
          <p className="text-[11.5px] text-muted-foreground">
            You said these are not costs of this property. They stay out of the list until you say
            otherwise.
          </p>
          {dismissed.map((d) => (
            <div key={d.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 flex-1 truncate text-[12px]">{d.description}</span>
              <span className="text-[11.5px] tnum text-muted-foreground">
                {/* A series has no single date — it is a run of them. Printing an
                    empty string where a date goes reads as missing data. */}
                {d.date ?? `a run of payments`} · <Money n={d.amount} currency={currency} />
              </span>
              <Button
                size="sm" variant="ghost" disabled={pending !== null}
                onClick={() => run(d.key, () => restoreProposal(propertyId, d.key))}
              >
                <Undo2 className="size-3.5" />
                Bring back
              </Button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
