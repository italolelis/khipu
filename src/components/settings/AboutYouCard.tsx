"use client";
import { useState } from "react";
import { DateInput } from "@/components/ui/date-input";
import { Section } from "@/components/ui/section";
import { aboutYouPatch, OCCUPATION_MAX, residenceLine } from "@/lib/profile-cards";
import { today } from "@/lib/subscriptions/cadence";
import { effectiveHorizon, type Preferences } from "@/lib/preferences";
import { TakeHomePayRow, TakeHomePaySummary } from "./TakeHomePayRow";
import { Num, SaveRow, type CardProps } from "./profile-card";
import { fieldClass, useCardSave } from "./profile-card-save";

/* ---------------------------------------------------------------------------
   ABOUT YOU (khipu-private#436, ADR-0033): the facts about the reader that several pages read.

   READ-FIRST. Shut, the card is two lines of what is saved: residence, then
   dependants, take-home pay, risk tolerance, horizon and retirement date. Open, it
   edits exactly those members and saves exactly those (`aboutYouPatch`).

   NO TAX HALF (#177, ADR-0044). The jurisdiction pack's questions, the marginal rate
   they produced and its override left with the Tax pack. Residence stays, as a plain
   country with nothing derived from it.

   THE SUMMARY READS THE SAVED PROFILE, NOT THE FIELDS BELOW IT. An unsaved edit must
   not change a line that claims to be what is stored.

   THE HORIZON: when a retirement date is saved the horizon is worked out from it
   (`effectiveHorizon`) and shown, not typed, and the card does not send it. It
   uses the SAVED date, never an input, so an edit cannot flip it before the reader
   has committed to a date.

   THE RETIREMENT DATE IS EDITED HERE since Goals and its Retirement reading left
   core (#173). It was saved from the projected-pot card there; it is a profile
   field, and Settings is where every profile field stays editable.
--------------------------------------------------------------------------- */


export function AboutYouCard({ profile, countries, defaultOpen = false, inferredTakeHome }: CardProps) {
  const { pending, msg, save } = useCardSave();
  const p = profile.preferences;
  const [residence, setResidence] = useState(profile.residence ?? "XX");
  const [taxNotes, setTaxNotes] = useState(profile.taxNotes ?? "");
  const [occupation, setOccupation] = useState(profile.occupation ?? "");
  const [dependants, setDependants] = useState(p.dependants);
  const [netMonthlyIncome, setNetMonthlyIncome] = useState(p.netMonthlyIncome);
  const [riskTolerance, setRiskTolerance] = useState<Preferences["riskTolerance"]>(p.riskTolerance);
  const [horizonYears, setHorizonYears] = useState(p.horizonYears);
  const [retirementDate, setRetirementDate] = useState(p.retirementDate ?? "");

  const horizon = effectiveHorizon(
    { horizonYears: p.horizonYears, retirementDate: p.retirementDate }, today());
  const derived = horizon.basis === "retirement-date";

  const summary = (
    <>
      <span className="block">
        {residenceLine(profile.residence, countries)}
      </span>
      <span className="block text-[12.5px] text-muted-foreground">
        {profile.occupation ? <>{profile.occupation}{" · "}</> : null}
        {p.dependants} {p.dependants === 1 ? "dependant" : "dependants"}
        {" · "}<TakeHomePaySummary value={p.netMonthlyIncome} currency={profile.currency} inferred={inferredTakeHome} />
        {" · "}{p.riskTolerance} risk
        {" · "}{horizon.years}-year horizon{derived ? " (to your retirement date)" : ""}
      </span>
    </>
  );

  return (
    <Section
      title="About you" collapsible defaultOpen={defaultOpen} summary={summary}
      description="Facts about you that the analysis and the budgets read."
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Country of residence</span>
          <select value={residence} onChange={(e) => setResidence(e.target.value)} className={fieldClass}>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        {/* OCCUPATION BESIDE RESIDENCE (ADR-0037): both are facts about the person. Free
            text, capped by the Operation. */}
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Occupation (optional)</span>
          <input
            type="text" className={fieldClass} value={occupation} maxLength={OCCUPATION_MAX}
            onChange={(e) => setOccupation(e.target.value)}
            placeholder="Software engineer, nurse, teacher…"
          />
          <span className="text-[11px] text-muted-foreground">
            What you do for a living. Leave it blank to say nothing.
          </span>
        </label>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">
          Anything else the analysis should know (optional)
        </span>
        <textarea
          value={taxNotes} onChange={(e) => setTaxNotes(e.target.value)} rows={2} className={fieldClass}
          placeholder="Income in a second country, a pending move…"
        />
      </label>

      <div className="grid gap-3.5 sm:grid-cols-2">
        <Num label="People who depend on your income" step={1} value={dependants}
          onChange={(v) => setDependants(Math.max(0, Math.round(v)))}
          help="A whole number." />
        <TakeHomePayRow value={netMonthlyIncome} currency={profile.currency} onChange={setNetMonthlyIncome}
          inferred={inferredTakeHome} />
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Risk tolerance</span>
          <select
            className={fieldClass} value={riskTolerance}
            onChange={(e) => setRiskTolerance(e.target.value as Preferences["riskTolerance"])}
          >
            <option value="conservative">Conservative: protect capital first</option>
            <option value="moderate">Moderate: balance growth and stability</option>
            <option value="aggressive">Aggressive: growth, accepting big swings</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Investment horizon (years)</span>
          <input
            type="number" step={1} className={fieldClass} disabled={derived}
            value={derived ? horizon.years : horizonYears}
            onChange={(e) => setHorizonYears(Number(e.target.value))}
          />
          <span className="text-[11px] text-muted-foreground">
            {derived ? "To your retirement date. Clear the date to type a horizon." : "As typed."}
          </span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Retirement date</span>
          <DateInput
            className={fieldClass} value={retirementDate}
            onChange={(e) => setRetirementDate(e.target.value)}
          />
          <span className="text-[11px] text-muted-foreground">
            Optional. When one is saved, your horizon runs to it.
          </span>
        </label>
      </div>

      <SaveRow pending={pending} msg={msg} onSave={() => save(aboutYouPatch({
        residence, taxNotes, occupation, dependants, netMonthlyIncome,
        riskTolerance, horizonYears, horizonDerived: derived, retirementDate,
      }))} />
    </Section>
  );
}
