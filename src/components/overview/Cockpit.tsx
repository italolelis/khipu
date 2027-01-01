"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Section } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { Money, WithAmounts } from "@/components/ui/money";
import { TONE_TEXT, SEVERITY_TONE } from "@/components/ui/tone";
import { Pace } from "@/components/charts/Pace";
import { attentionOf } from "@/lib/attention";
import { monthPace } from "@/lib/pillars";
import type { Domain, Overview } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The overview's two readings of now: what is worth doing, and the month in flight.

   THE SCORE IS `./Health.tsx` and the lead figure is `./MoneyFlow.tsx`. What lives here is
   what they leave out: the findings worth acting on, ranked as `lib/signals.ts` ranks
   them, and the month still running, which no closed-month figure can describe. Nothing in
   this file reaches for data.
--------------------------------------------------------------------------- */

type Row = {
  key: string;
  /** The area a finding belongs to; absent on a row that is not a finding (a sync gap). */
  domain?: Domain;
  title: ReactNode;
  /** One line: why it is on the list. */
  why: ReactNode;
  /** What it is worth, or how pressing it is. */
  worth: ReactNode;
  /**
   * The page that answers it. ABSENT ON A FINDING THAT NAMES NO PAGE: those opened
   * `/insights` until #174 removed it, and a row linking back to the page it sits
   * on is a link that goes nowhere, so it is drawn as a row and not a link.
   */
  href?: string;
};

/**
 * The first sentence of a finding's detail.
 *
 * A finding is written as two or three sentences: what is true, then why it matters and
 * how it was worked out. The first is the one a list needs, and it is whole, where a
 * clamp would cut the reason in half. `GET /signals` still carries all of it. A full stop
 * inside an amount or a name ("€12.99", "Acme Inc. since") is not the end of one.
 */
export function firstSentence(text: string): string {
  return /^.*?[.!?](?=\s+[A-Z0-9€$£]|\s*$)/s.exec(text)?.[0] ?? text;
}

/**
 * What is worth doing, as a ranked list.
 *
 * MONEY FIRST, BY VALUE A YEAR, then whatever is severe enough to be worth a look, in the
 * order the report ranks them in full, and ahead of both a bank that has stopped feeding
 * the figures, because every number on the page is short until it is fixed. Four at most.
 *
 * THE HEADING ADDS UP THE ROWS UNDER IT and not the whole report, so the reader can check
 * it by reading down. ROWS AND NOT CARDS (ADR-0048): it was a tinted panel holding a
 * bordered card for each finding, with an icon in a circle on each, and the sum the
 * reader came for was in 12px under the title.
 *
 * A gap in the DATA (a bank not syncing) is told apart from a gap in the finances by what
 * the row says, in those words.
 */
export function Attention({ data }: { data: Overview }) {
  const { signals } = data;
  const shown = attentionOf(data);
  const rows: Row[] = [
    ...shown.gaps.map((g): Row => ({
      key: `gap-${g.name}`,
      title: `${g.name} ${g.failing ? "stopped syncing" : "has not synced lately"}`,
      why: <>A gap in the data since <Dt iso={g.since} />, so every figure here is short.</>,
      worth: <span className={TONE_TEXT.warn}>Fix first</span>,
      href: "/sources",
    })),
    ...shown.findings.map((s): Row => {
      const severity = s.severity ?? "medium";
      return {
        key: s.id, domain: s.domain, href: s.href,
        title: <WithAmounts text={s.title} />,
        why: <WithAmounts text={firstSentence(s.detail)} />,
        worth: s.annualValue !== undefined
          ? <><span className="font-semibold text-foreground"><Money n={s.annualValue} currency={signals.currency} /></span> a year</>
          : <span className={cn("first-letter:uppercase", TONE_TEXT[SEVERITY_TONE[severity]])}>{severity} priority</span>,
      };
    }),
  ];
  const value = shown.findings.reduce((n, s) => n + (s.annualValue ?? 0), 0);
  const n = rows.length;
  /* "NOTHING NEEDS YOU" IS SAID ONLY WHEN THE REPORT IS EMPTY. With findings in it
     and none worth a row, it says none is pressing: the findings exist, and the
     heading does not deny them. */
  const title = value > 0 ? <>Worth doing: <Money n={value} currency={signals.currency} /> a year</>
    : n > 0 ? `${n} ${n === 1 ? "thing" : "things"} worth your attention`
      : shown.total > 0 ? "Nothing pressing right now" : "Nothing needs you right now";

  return (
    <Section title={title}>
      {n > 0 && (
        <ol data-slot="attention" className="border-b border-border">
          {rows.map((x) => {
            const inner = (
              <>
                <span className="min-w-0">
                  <span className="block font-semibold group-hover/row:underline">{x.title}</span>
                  <span className="block text-pretty text-muted-foreground">{x.why}</span>
                </span>
                <span className="shrink-0 text-right whitespace-nowrap text-muted-foreground tnum">{x.worth}</span>
              </>
            );
            const cls = "group/row flex items-start justify-between gap-6 py-3 text-base underline-offset-4";
            return (
              <li key={x.key} data-card={x.key} data-domain={x.domain} className="border-t border-border">
                {x.href ? <Link href={x.href} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>}
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}

/** The month still running, against a typical one: the heading is the reading, the chart its evidence. */
export function MonthSoFar({ data }: { data: Overview }) {
  const f = data.soFar;
  /* NOTHING WHILE A SOURCE IS BROKEN. The list beside this already says the bank has
     stopped syncing, and the month is short of whatever it has not sent. */
  if (!f || f.incompleteBecause) return null;
  const c = data.currency;
  const pace = monthPace(f);
  const month = f.label.split(" ")[0]!;
  const away = pace.projected === undefined ? 0 : Math.abs(pace.projected - Math.round(f.typicalVariable));
  const ended = f.day >= f.days;
  const heads = ended ? "ends" : "is heading";

  return (
    <Section
      title={pace.projected === undefined ? <>{month} so far: <Money n={f.spentVariable} currency={c} /></>
        : pace.verdict === "on" ? `${month} ${heads} close to a typical month`
          : <>{month} {heads} <Money n={away} currency={c} /> {pace.verdict} a typical month</>}
      description={pace.projected === undefined
        ? <>Day-to-day spending to day {f.day}. Too early in the month to call a pace.</>
        : <>Day-to-day spending so far, <Money n={f.spentVariable} currency={c} /> by day {f.day}.</>}
    >
      {f.byDay && (
        <Pace byDay={f.byDay} typical={f.typicalVariable} days={f.days} projected={pace.projected}
          month={month} currency={c} />
      )}
    </Section>
  );
}
