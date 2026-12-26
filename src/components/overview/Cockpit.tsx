"use client";
import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { BellRing, CheckCircle2, Unplug } from "lucide-react";
import { cn } from "@/lib/utils";
import { Section } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { Money, WithAmounts } from "@/components/ui/money";
import { TONE_TEXT, TONE_TINT, TONE_VAR, SEVERITY_TONE, type Tone } from "@/components/ui/tone";
import { DOMAIN_ICON, DOMAIN_LABEL } from "@/components/insights/domain";
import { monthPace } from "@/lib/pillars";
import type { Domain, Overview } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The overview's two instruments below the lead figure: what needs you, and the
   month in flight.

   THE SCORE IS `./Health.tsx` and the lead figure with its three terms is
   `./MoneyFlow.tsx`. What lives here is what they leave out: the findings worth
   acting on this week, ranked as `lib/signals.ts` ranks them, and the month still
   running, which no closed-month figure can describe. Nothing in this file
   reaches for data — the banner reads the ranked findings and the sync gaps the
   overview already carries, the month reads the current period.
--------------------------------------------------------------------------- */

/** How many cards the banner holds; the full ranked report is `GET /signals`. */
const CARDS = 4;

type Card = {
  key: string;
  icon: ComponentType<{ className?: string; role?: "img"; "aria-label"?: string }>;
  /** The area a finding belongs to; absent on a card that is not a finding (a sync gap). */
  domain?: Domain;
  tone: Tone;
  title: ReactNode;
  /** The figure or the state that makes it worth a look: "€570 a year", "High priority", a sync gap's date. */
  meta: ReactNode;
  metaTone: Tone;
  /**
   * The page that answers it. ABSENT ON A FINDING THAT NAMES NO PAGE: those opened
   * `/insights` until #174 removed it, and a card linking back to the page it sits
   * on is a link that goes nowhere, so it is drawn as a card and not a link.
   */
  href?: string;
};

/* ---------------------------------------------------------------------------
   WHAT NEEDS YOU IS A RANKED LIST, AND A GAP IN THE DATA IS ALWAYS AHEAD OF A
   MONEY FINDING (#105). A figure that a stopped bank has left short is wrong
   until the bank is fixed, so every finding below it, "move this idle cash",
   is advice drawn from numbers that may be false. Fix the data, then act on the
   finances: the two are told apart in those words, "a gap in the data", and the
   first is listed first. Then the money findings, largest a year first, then
   what is severe, which is the order `lib/signals.ts` ranks them in.
--------------------------------------------------------------------------- */

const CARD = "flex h-full items-start gap-3 rounded-xl bg-card px-3 py-2 ring-1 ring-border";

/** A card that opens its page when it has one, and is only a card when it does not. */
function CardFrame({ href, children, ...data }: {
  href?: string; children: ReactNode; "data-card": string; "data-domain"?: Domain;
}) {
  return href
    ? <Link href={href} {...data} className={cn(CARD, "transition-shadow hover:ring-foreground/25")}>{children}</Link>
    : <div {...data} className={CARD}>{children}</div>;
}

/**
 * What needs you, as a ranked list of cards.
 *
 * MONEY FIRST, BY VALUE A YEAR, then whatever is severe enough to be worth a
 * look — the same two lists, in the same order, the report ranks in full — and
 * ahead of both, a bank that has stopped feeding the figures, because every
 * number on the page is short until it is fixed. Four at most: a cockpit with
 * twelve lit lamps is a cockpit nobody reads.
 *
 * CARDS, NOT SENTENCES — the owner's call, on seeing the score card carry the
 * top finding as a paragraph with a monospace line of its workings, and a bank's
 * broken sync as an amber block: "way too verbose and barely provides value. The
 * cards are much nicer." Each card is the finding's own title and the one figure
 * that makes it worth a look, and it opens the page that answers it. The
 * sentence and its workings stay off the home screen; they were on `/insights`
 * until #174 removed it, and `GET /signals` still carries them.
 *
 * A BANNER ACROSS THE PAGE, after MyCFO's "3 transactions need your attention",
 * and it earns its place for the reason docs/concepts/design.md § 1 gives: every card has a
 * state that clears when you act. A gap in the DATA (a bank not syncing) is told
 * apart from a gap in the finances by what the card says, in those words.
 */
export function Attention({ data }: { data: Overview }) {
  const { signals } = data;
  const severe = signals.worthAttention.filter((s) => s.severity === "critical" || s.severity === "high");
  const gaps: Card[] = data.gaps.map((g) => ({
    key: `gap-${g.name}`, icon: Unplug, tone: "warn",
    title: `${g.name} ${g.failing ? "stopped syncing" : "has not synced lately"}`,
    meta: <>a gap in the data since <Dt iso={g.since} /></>, metaTone: "muted",
    href: "/sources",
  }));
  const findings: Card[] = [...signals.worthMoney, ...severe].map((s) => {
    const valued = s.annualValue !== undefined;
    return {
      key: s.id, icon: DOMAIN_ICON[s.domain], domain: s.domain, tone: valued ? "pos" : SEVERITY_TONE[s.severity ?? "medium"],
      title: <WithAmounts text={s.title} />,
      meta: valued ? <><Money n={s.annualValue!} currency={signals.currency} /> a year</> : `${s.severity ?? "medium"} priority`,
      metaTone: valued ? "pos" : SEVERITY_TONE[s.severity ?? "medium"],
      href: s.href,
    };
  });
  const cards = [...gaps, ...findings].slice(0, CARDS);
  const total = signals.worthMoney.length + signals.worthAttention.length;
  const n = cards.length;
  const urgent = gaps.length > 0 || cards.some((c) => c.tone === "warn" || c.tone === "neg");
  /* "NOTHING NEEDS YOU" IS SAID ONLY WHEN THE REPORT IS EMPTY. With findings in it
     and none worth a card, it says none is pressing: the findings exist, and the
     heading does not deny them. (It once sat beside an "All 4 on Insights" link,
     which #174 removed with the page.) */
  const title = n > 0 ? `${n} ${n === 1 ? "thing" : "things"} worth your attention`
    : total > 0 ? "Nothing pressing right now" : "Nothing needs you right now";

  return (
    <Section
      title={title}
      icon={n === 0 ? CheckCircle2 : BellRing}
      iconTone={n === 0 ? "pos" : urgent ? "warn" : "default"}
      /* TINTED ONLY WHEN SOMETHING IS ACTUALLY URGENT, brand-tinted otherwise:
         a banner that is always loud is one a reader learns to skip. */
      className={cn(n > 0 && TONE_TINT[urgent ? "warn" : "brand"])}>
      {n > 0 && (
        <ol data-slot="attention" className="flex flex-col gap-1.5">
          {cards.map((x) => (
            <li key={x.key} className="min-w-0">
              <CardFrame href={x.href} data-card={x.key} data-domain={x.domain}>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full"
                  style={{ background: `color-mix(in oklab, ${TONE_VAR[x.tone]} 15%, transparent)`, color: TONE_VAR[x.tone] }}>
                  {/* THE AREA IS THE ICON'S ACCESSIBLE NAME, NOT VISIBLE TEXT: the card's
                      words are already the budget, and a mark with no name tells a screen
                      reader nothing about which area the finding is from. */}
                  {x.domain
                    ? <x.icon className="size-4" role="img" aria-label={DOMAIN_LABEL[x.domain]} />
                    : <x.icon className="size-4" aria-hidden />}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="line-clamp-2 text-[13px] leading-snug font-medium">{x.title}</span>
                  <span className={cn("text-[12px] tnum first-letter:uppercase", TONE_TEXT[x.metaTone])}>{x.meta}</span>
                </span>
              </CardFrame>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

export function MonthSoFar({ data }: { data: Overview }) {
  const f = data.soFar;
  /* NOTHING WHILE A SOURCE IS BROKEN. The notice above the gauges already says
     the bank has stopped syncing, and a card here saying this month is
     therefore incomplete was the page repeating itself — at the cost of a
     sixth of a phone screen. */
  if (!f || f.incompleteBecause) return null;
  const c = data.currency;
  const pace = monthPace(f);
  const paceTone: Tone = pace.verdict === "over" ? "neg" : pace.verdict === "under" ? "pos" : "default";

  return (
    <Section title={`${f.label.split(" ")[0]} so far`}
      badges={<span className="text-[12px] text-muted-foreground">day {f.day} of {f.days}</span>}>
      <div className="flex flex-col gap-1.5">
          <div className="text-[22px] font-semibold leading-tight tracking-tight"><Money n={f.spentVariable} currency={c} /></div>
          <p className="text-[12px] text-muted-foreground">
            discretionary · a typical month is <Money n={f.typicalVariable} currency={c} />
          </p>
          {pace.projected !== undefined ? (
            <p className={cn("text-[12px] font-medium", TONE_TEXT[paceTone])}>
              On course for <Money n={pace.projected} currency={c} />
              {pace.verdict === "over" ? " — above typical" : pace.verdict === "under" ? " — below typical" : " — about typical"}
            </p>
          ) : (
            <p className="text-[12px] text-muted-foreground">Too early in the month to call a pace.</p>
          )}
      </div>
    </Section>
  );
}
