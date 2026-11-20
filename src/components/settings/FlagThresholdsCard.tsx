"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { changedThresholds, thresholdsPatch, type ChangedThreshold } from "@/lib/profile-cards";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import { Num, SaveRow, type CardProps } from "./profile-card";
import { useCardSave } from "./profile-card-save";

/* ---------------------------------------------------------------------------
   WHEN TO FLAG (khipu-private#436, ADR-0033): the Thresholds, the points past which Khipu flags
   something. Every one has a default it can defend; a reader changes one to disagree,
   not to describe themselves (GLOSSARY.md).

   ONLY WHAT THE READER CHANGED IS LISTED (khipu-private#437). A list of four values that mostly
   equal their defaults says nothing, so the card names the ones moved, each beside its
   default, and says so when none has. The rest are behind "Adjust". The list is read
   from the SAVED preferences, not from what is typed in the boxes, so an edit not yet
   saved never appears as a change.

   A RESET IS THE CARD'S OWN SAVE, with the default as the one value and the other three
   taken from what is saved: a half-typed edit to a neighbour must not ride along on a
   button that says it resets something else. It saves its own four members and no
   others.
--------------------------------------------------------------------------- */

const ALL_DEFAULT = "Every threshold is at its default.";
const describe = (c: ChangedThreshold) =>
  `${c.label} ${c.value}${c.unit} (default ${c.defaultValue}%)`;

/** `adjusting` opens the fields at first draw, for a test: the reader presses "Adjust". */
export function FlagThresholdsCard({ profile, defaultOpen = false, adjusting: adjustingAtStart = false }:
  CardProps & { adjusting?: boolean }) {
  const { pending, msg, save } = useCardSave();
  const p = profile.preferences;
  const [adjusting, setAdjusting] = useState(adjustingAtStart);
  const changed = changedThresholds(p);
  const [highInterestRate, setHigh] = useState(p.highInterestRate);
  const [idleCashRate, setIdle] = useState(p.idleCashRate);
  const [cashBenchmarkRate, setBench] = useState(p.cashBenchmarkRate);
  const [concentrationWarn, setConc] = useState(p.concentrationWarn);

  const setters = {
    highInterestRate: setHigh, idleCashRate: setIdle,
    cashBenchmarkRate: setBench, concentrationWarn: setConc,
  };
  const reset = (c: ChangedThreshold) => {
    setters[c.key](c.defaultValue);
    save(thresholdsPatch({
      highInterestRate: p.highInterestRate, idleCashRate: p.idleCashRate,
      cashBenchmarkRate: p.cashBenchmarkRate, concentrationWarn: p.concentrationWarn,
      [c.key]: DEFAULT_PREFERENCES[c.key],
    }));
  };

  return (
    <Section
      title="When to flag" collapsible defaultOpen={defaultOpen}
      description="What counts as worth flagging. Every one has a defensible default; change one only if you disagree."
      summary={changed.length === 0 ? ALL_DEFAULT : changed.map(describe).join(" · ")}
    >
      {changed.length === 0 ? (
        <p className="text-[13px] text-foreground">{ALL_DEFAULT}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {changed.map((c) => (
            <li key={c.key} className="flex items-center justify-between gap-3 text-[13px]">
              <span>{describe(c)}</span>
              <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => reset(c)}>
                Reset to default
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button type="button" variant="outline" size="sm" aria-expanded={adjusting}
          onClick={() => setAdjusting((v) => !v)}>
          {adjusting ? "Done adjusting" : "Adjust"}
        </Button>
      </div>
      {adjusting ? <>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Num label="Flag a single position above (% of portfolio)"
            value={concentrationWarn} onChange={setConc} />
          <Num label="Debt counts as high-interest from (% a year)"
            value={highInterestRate} onChange={(v) => setHigh(Math.max(0, v))} step={0.5}
            help="A credit account or loan charging at least this is proposed as a Goal to repay, ahead of investing. One with no stated rate is never judged." />
          <Num label="Flag cash earning less than (% a year)"
            value={idleCashRate} onChange={setIdle} step={0.1} />
          <Num label="Compare idle cash against (% a year)"
            value={cashBenchmarkRate} onChange={setBench} step={0.1}
            help="Roughly what a money-market fund or top savings account pays." />
        </div>
        <SaveRow pending={pending} msg={msg} onSave={() => save(thresholdsPatch({
          highInterestRate, idleCashRate, cashBenchmarkRate, concentrationWarn,
        }))} />
      </> : msg && (
        // A reset's outcome, when the fields (and their SaveRow) are not drawn.
        <span role="status" className={`text-[12.5px] ${msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]"}`}>
          {msg.text}
        </span>
      )}
    </Section>
  );
}
