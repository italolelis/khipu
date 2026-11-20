"use client";
import { useState } from "react";
import { Section } from "@/components/ui/section";
import { targetsPatch } from "@/lib/profile-cards";
import { Num, SaveRow, type CardProps } from "./profile-card";
import { useCardSave } from "./profile-card-save";

/* ---------------------------------------------------------------------------
   WHAT YOU'RE AIMING FOR (khipu-private#436, ADR-0033): the two Targets.

   A Target is a standard the household holds itself to, with no date (GLOSSARY.md).
   These two stay in Settings because five surfaces read them, the health score, the
   signals, the budgets and the goal ladder among them, so none of those is their home.

   READ-FIRST: shut, the card states both as they are saved. Open, it edits those two
   and saves those two.
--------------------------------------------------------------------------- */

export function TargetsCard({ profile, defaultOpen = false }: CardProps) {
  const { pending, msg, save } = useCardSave();
  const p = profile.preferences;
  const [targetSavingsRate, setRate] = useState(p.targetSavingsRate);
  const [emergencyMonths, setMonths] = useState(p.emergencyMonths);

  return (
    <Section
      title="What you're aiming for" collapsible defaultOpen={defaultOpen}
      description="The standards your figures are held against. Falling short of one is a finding."
      summary={<>
        Savings rate {p.targetSavingsRate}% of net income
        {" · "}emergency fund of {p.emergencyMonths} {p.emergencyMonths === 1 ? "month" : "months"} of committed spend
      </>}
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Num label="Target savings rate (%)" value={targetSavingsRate} onChange={setRate} />
        <Num label="Emergency fund target (months of committed spend)"
          value={emergencyMonths} onChange={setMonths} />
      </div>
      <SaveRow pending={pending} msg={msg}
        onSave={() => save(targetsPatch({ targetSavingsRate, emergencyMonths }))} />
    </Section>
  );
}
