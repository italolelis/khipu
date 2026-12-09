"use client";
import { Info } from "lucide-react";
import { NumberInput } from "@/components/ui/number-input";
import type { Jurisdiction, MarginalEstimate, TaxAnswers } from "@/lib/tax/types";
import { OCCUPATION_MAX } from "@/lib/profile-cards";
import { cn } from "@/lib/utils";
import { FieldHint } from "./profile-card";
import { fieldClass } from "./profile-card-save";

/* ---------------------------------------------------------------------------
   The tax half of About you when it is open: the questions the SELECTED pack asks,
   the estimate they produce, the override and the notes.

   Progressive disclosure still earns its place: only the questions the selected
   jurisdiction asks are drawn. A German reader is asked about church tax; nobody
   else ever sees the field. A residence with no pack gets one sentence and no
   questions, which is the fallback pack's silence made visible.

   STATE LIVES IN THE CARD, so one Save sends it with the rest of About you.
--------------------------------------------------------------------------- */

export function AboutYouTax({
  residence, onResidence, jurisdictions, fields, answers, onAnswer, estimate,
  manualRate, onManualRate, marginalRate, onMarginalRate, taxNotes, onTaxNotes,
  occupation, onOccupation,
}: {
  residence: string; onResidence: (code: string) => void;
  jurisdictions: Array<{ code: string; name: string }>;
  fields: Jurisdiction["fields"];
  answers: TaxAnswers; onAnswer: (k: string, v: TaxAnswers[string]) => void;
  estimate: MarginalEstimate | null;
  manualRate: boolean; onManualRate: (v: boolean) => void;
  marginalRate: string; onMarginalRate: (v: string) => void;
  taxNotes: string; onTaxNotes: (v: string) => void;
  occupation: string; onOccupation: (v: string) => void;
}) {
  return (
    <section className="flex flex-col gap-3.5">
      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        The marginal rate is worked out from these, so it is never typed in.
      </p>

      <div className="grid gap-3.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Tax residence</span>
          <select
            value={residence} onChange={(e) => onResidence(e.target.value)}
            className={fieldClass}
          >
            {jurisdictions.map((j) => <option key={j.code} value={j.code}>{j.name}</option>)}
          </select>
        </label>
        {/* OCCUPATION BESIDE RESIDENCE (ADR-0037): both are facts about the person, and the
            Work expense proposal reads this one. Free text, capped by the Operation. */}
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Occupation (optional)</span>
          <input
            type="text" className={fieldClass} value={occupation} maxLength={OCCUPATION_MAX}
            onChange={(e) => onOccupation(e.target.value)}
            placeholder="Software engineer, nurse, teacher…"
          />
          <span className="text-[11px] text-muted-foreground">
            What you do for a living. Tax years that look at work expenses read it; leave it blank to say nothing.
          </span>
        </label>
      </div>

      {residence === "XX" ? (
        <p className="rounded-lg bg-surface-2 px-3.5 py-3 text-[12px] leading-relaxed text-muted-foreground">
          With no residence set, the analysis will not reason about tax at all.
        </p>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f.key} className={f.type === "boolean" ? "sm:col-span-2" : ""}>
              {f.type === "boolean" ? (
                <label className="flex items-start gap-2.5">
                  <input
                    type="checkbox" className="mt-0.5"
                    checked={answers[f.key] === true}
                    onChange={(e) => onAnswer(f.key, e.target.checked)}
                  />
                  <span>
                    <span className="text-[12.5px]">{f.label}</span>
                    <FieldHint hint={f.help} label={f.label} block />
                  </span>
                </label>
              ) : (
                <label className="flex flex-col gap-1.5">
                  <span className="text-[11.5px] font-medium text-muted-foreground">
                    {f.label}{f.optional ? " (optional)" : ""}
                  </span>
                  {f.type === "choice" ? (
                    <select
                      className={fieldClass} value={String(answers[f.key] ?? "")}
                      onChange={(e) => onAnswer(f.key, e.target.value)}
                    >
                      <option value="">—</option>
                      {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    /* NO `fieldClass` HERE: `NumberInput` carries the shared styling, and
                       layering the fork over it gave this one control a brand border AND a
                       ring, which nothing else in Settings does. */
                    <NumberInput
                      value={String(answers[f.key] ?? "")}
                      onValueChange={(v) => onAnswer(f.key, v)}
                    />
                  )}
                  <FieldHint hint={f.help} label={f.label} />
                </label>
              )}
            </div>
          ))}
        </div>
      )}

      {estimate && !manualRate && (
        <div className="rounded-lg bg-surface-2 px-3.5 py-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-[11.5px] text-muted-foreground">Estimated marginal rate</span>
            <span className="text-[19px] font-semibold tnum">{estimate.rate.toFixed(1)}%</span>
            <span className="text-[11.5px] text-muted-foreground">{estimate.breakdown.join(" + ")}</span>
          </div>
          <ul className="mt-2 flex flex-col gap-0.5">
            {estimate.caveats.map((c, i) => (
              <li key={i} className="flex gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
                <Info className="mt-0.5 size-3 shrink-0" aria-hidden /> {c}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-muted-foreground/80">
            Recalculated whenever you save, so a change to the brackets takes effect without
            you re-entering anything.
          </p>
        </div>
      )}

      <label className="flex items-center gap-2.5">
        <input type="checkbox" checked={manualRate} onChange={(e) => onManualRate(e.target.checked)} />
        <span className="text-[12.5px]">I know my marginal rate, let me set it directly</span>
      </label>
      {manualRate && (
        <label className="flex max-w-[14rem] flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Marginal rate (%)</span>
          <input
            type="number" step="0.01" min="0" max="100"
            value={marginalRate} onChange={(e) => onMarginalRate(e.target.value)} className={fieldClass}
          />
        </label>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">
          Anything else the analysis should know (optional)
        </span>
        <textarea
          value={taxNotes} onChange={(e) => onTaxNotes(e.target.value)} rows={2} className={fieldClass}
          placeholder="Income in a second country, allowances already used, a pending move…"
        />
      </label>
    </section>
  );
}
