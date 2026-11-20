"use client";

import { useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { Empty, Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { VALUATION_CHOICES } from "@/lib/property/labels";
import type { ValuationView } from "@/lib/property";
import { chooseValuation, removeValuation, saveValuation } from "@/app/property/actions";
import { amountOf } from "@/lib/money/parse";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   What somebody says it is worth, and who said it.

   A VALUATION IS A CLAIM, NOT A FACT, and this section is built so no reader can
   forget that. Every row carries who made it, the date it is FOR, and what it was
   based on; nothing replaces anything, because three estimates that disagree are
   more informative than the last one written down.

   THE REFUSAL IS VISIBLE, NOT SILENT. A model estimate and an index adjustment
   are shown in full, with their source, and simply have no button to choose them.
   Hiding them would be worse: the reader would not know the app had an opinion it
   declined to use. An index applied to one flat produces a number about the
   region, which is the most convincing wrong answer available.

   COST IS ALWAYS ONE CLICK AWAY. It is the only figure here that can be checked
   against a transaction, so it is never a dead end.
--------------------------------------------------------------------------- */

export function PropertyValuations({ propertyId, currency, atCost, valuations, valueBasis, onFlash }: {
  propertyId: number;
  currency: string;
  atCost: number;
  valuations: ValuationView[];
  valueBasis: "cost" | "valuation";
  onFlash: (message: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ValuationView | null>(null);
  const [pending, setPending] = useState(false);

  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    setPending(true);
    const r = await fn();
    setPending(false);
    onFlash(r.message);
    return r.ok;
  };

  return (
    <>
      <Section
        title="Valuations"
        description="Every estimate ever recorded, newest first. Nothing replaces anything — the disagreement is the information."
        actions={
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" />
            Record one
          </Button>
        }
      >
        <div className="flex flex-col gap-2">
          {/* COST FIRST, AND ALWAYS PRESENT. It is the default and the fallback,
              and showing it as a row means choosing it is the same gesture as
              choosing anything else rather than a hidden "reset". */}
          <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-surface-2 px-3.5 py-3">
            <span className="flex flex-wrap items-baseline gap-1.5 text-[12.5px]">
              <span className="font-medium">At cost</span>
              <span className="text-[11px] text-muted-foreground">
                price plus the acquisition costs that have been paid — checkable against your
                transactions
              </span>
            </span>
            <span className="flex items-center gap-2">
              <span className="tnum text-[12.5px]"><Money n={atCost} currency={currency} /></span>
              {valueBasis === "cost" ? (
                <Badge variant="secondary">
                  <Check className="size-3" />
                  carried at this
                </Badge>
              ) : (
                <Button variant="ghost" size="xs" disabled={pending}
                        onClick={() => void run(() => chooseValuation(propertyId, null))}>
                  Use cost instead
                </Button>
              )}
            </span>
          </div>

          {valuations.length === 0 ? (
            <Empty>
              No valuation recorded. The property is carried at cost, which is a fact rather than
              a claim.
            </Empty>
          ) : valuations.map((v) => (
            <div
              key={v.id}
              className="flex flex-col gap-1.5 rounded-lg bg-surface-2 px-3.5 py-3"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12.5px]">
                <span className="flex flex-wrap items-baseline gap-1.5">
                  <span className="font-medium">{v.methodLabel}</span>
                  <span className="text-[11px] text-muted-foreground">
                    for <Dt iso={v.asOf} />
                    {v.source ? ` · ${v.source}` : ""}
                    {v.confidence ? ` · ${v.confidence} confidence` : ""}
                  </span>
                  {!v.admissible && (
                    <Badge variant="outline">cannot be an asset value</Badge>
                  )}
                </span>
                <span className="flex items-center gap-2">
                  <span className="tnum">
                    <Money n={v.value} currency={v.currency} />
                    {/* BOTH ENDS OR NEITHER. `low ?? value` presented the central
                        estimate as the bottom of a range, which is a claim the
                        source never made — and it stopped being hypothetical when
                        the valuation research began REFUSING a single bound that
                        contradicted its own centre, so a low-only figure became a
                        designed outcome rather than a freak reply. `ValuationAssist`
                        already required both; this did not. */}
                    {v.low != null && v.high != null && (
                      <span className="text-[11px] text-muted-foreground">
                        {" "}(<Money n={v.low} currency={v.currency} />–<Money n={v.high} currency={v.currency} />)
                      </span>
                    )}
                  </span>
                  {v.usedForNetWorth && v.admissible ? (
                    <Badge variant="secondary">
                      <Check className="size-3" />
                      carried at this
                    </Badge>
                  ) : v.admissible ? (
                    <Button variant="ghost" size="xs" disabled={pending}
                            onClick={() => void run(() => chooseValuation(propertyId, v.id))}>
                      Carry at this
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Remove the ${v.methodLabel.toLowerCase()} of ${v.asOf}`}
                    disabled={pending}
                    onClick={() => setRemoving(v)}
                    className="text-muted-foreground hover:text-destructive disabled:opacity-55"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </span>
              </div>

              {v.basis && (
                <p className="text-[11px] leading-snug text-muted-foreground">{v.basis}</p>
              )}
              {v.url && (
                /* THE BARE HOST, never a friendly label. There is no provider
                   domain to check this against, so the reader sees where they are
                   being sent before they go. */
                <a
                  href={v.url} target="_blank" rel="noopener noreferrer"
                  className="self-start text-[11px] text-muted-foreground underline hover:text-foreground"
                >
                  {hostOf(v.url)}
                </a>
              )}
              {!v.admissible && (
                <p className="text-[11px] leading-snug text-muted-foreground">
                  Shown with its source and kept out of net worth. It is an estimate, not evidence
                  — an index applied to one property produces a number about the region.
                </p>
              )}
            </div>
          ))}
        </div>
      </Section>

      {adding && (
        <ValuationDialog
          propertyId={propertyId}
          currency={currency}
          onClose={() => setAdding(false)}
          onSaved={onFlash}
        />
      )}

      {removing && (
        <Dialog
          label={`Remove the ${removing.methodLabel.toLowerCase()} of ${removing.asOf}`}
          title={`Remove the ${removing.methodLabel.toLowerCase()} of ${removing.asOf}?`}
          description={
            removing.usedForNetWorth && removing.admissible
              ? "This is the figure the property is currently carried at, so it will go back to cost."
              : "Estimates accumulate on purpose, but a typo is not a disagreement."
          }
          busy={pending}
          submitLabel="Remove it"
          onCancel={() => setRemoving(null)}
          onSubmit={() => void run(() => removeValuation(removing.id))
            .then((ok) => { if (ok) setRemoving(null); })}
        >
          <></>
        </Dialog>
      )}
    </>
  );
}

/** The host alone, so a link cannot dress itself up as something it is not. */
function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/**
 * Recording an estimate by hand.
 *
 * ONLY THE FOUR ADMISSIBLE METHODS ARE OFFERED. A model estimate and an index
 * adjustment are written by the app, never typed in — offering them would invite
 * a reader to enter a number and label it as evidence.
 *
 * `as of` DEFAULTS TO NOTHING. It is the date the estimate is FOR, not the date it
 * was typed, and prefilling today would quietly turn a two-year-old appraisal into
 * a current one.
 */
function ValuationDialog({ propertyId, currency, onClose, onSaved }: {
  propertyId: number;
  currency: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    method: "appraisal",
    value: "",
    low: "",
    high: "",
    asOf: "",
    source: "",
    basis: "",
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const chosen = VALUATION_CHOICES.find((c) => c.value === form.method);
  const num = amountOf;

  async function submit() {
    setError(null);
    setPending(true);
    const r = await saveValuation({
      propertyId,
      value: amountOf(form.value) ?? Number.NaN,
      low: num(form.low),
      high: num(form.high),
      currency,
      asOf: form.asOf,
      method: form.method,
      source: form.source.trim() || null,
      basis: form.basis.trim() || null,
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label="Record a valuation"
      title="Record a valuation"
      description="Recording one does not make it the figure your net worth uses. Choosing it is a separate step, and only some kinds may be chosen at all."
      error={error}
      busy={pending}
      submitLabel="Record it"
      onCancel={onClose}
      onSubmit={submit}
      submitDisabled={!form.asOf || form.value.trim() === ""}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="How it was arrived at" className="sm:col-span-2" hint={chosen?.hint}>
          <select
            className={inputClass} value={form.method} disabled={pending}
            onChange={(e) => set("method", e.target.value)}
          >
            {VALUATION_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
        </Field>

        <Field label={`Estimate (${currency})`}>
          <NumberInput value={form.value} disabled={pending}
            onValueChange={(v) => set("value", v)}
          />
        </Field>

        <Field
          label="As of"
          hint="The date the estimate is FOR, not today — a two-year-old figure should look two years old."
        >
          <DateInput value={form.asOf} disabled={pending}
            onChange={(e) => set("asOf", e.target.value)}
          />
        </Field>

        <Field label={`Low (${currency})`} optional
          hint="Where the source gave a range.">
          <NumberInput value={form.low} disabled={pending}
            onValueChange={(v) => set("low", v)}
          />
        </Field>

        <Field label={`High (${currency})`} hint="A single number implies a precision nobody selling has experienced.">
          <NumberInput value={form.high} disabled={pending}
            onValueChange={(v) => set("high", v)}
          />
        </Field>

        <Field label="Who said so" className="sm:col-span-2" hint="The firm, the portal, the agent.">
          <input
            className={inputClass} value={form.source} disabled={pending}
            onChange={(e) => set("source", e.target.value)}
          />
        </Field>

        <Field label="On what basis" className="sm:col-span-2" hint="One line on what it was based on.">
          <input
            className={inputClass} value={form.basis} disabled={pending}
            onChange={(e) => set("basis", e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
