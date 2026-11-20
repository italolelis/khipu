"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown } from "lucide-react";
import { SEVERITY_TONE, TONE_VAR } from "@/components/ui/tone";
import { onTheTableLine, type Verdict } from "@/lib/verdict";
import type { Signal } from "@/lib/signals";
import { DOMAIN_ICON, DOMAIN_LABEL } from "./domain";
import { cn } from "@/lib/utils";
import { Money, WithAmounts } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   The two renderings of a deterministic finding, shared by the surfaces that
   show one.

   THEY LIVED IN `views/Overview.tsx` AND THE OVERVIEW WAS THE ONLY CALLER, which
   was true right up until `/insights` existed. Moving them is not a tidy-up: the
   verdict sentence appears on the overview and the ranked rows appear on
   insights, so leaving them in a view would mean one route importing another
   route's private functions — the shape `AGENTS.md` § The component tiers refuses.

   NOTHING ABOUT EITHER CHANGED IN THE MOVE. `SignalRow` still decides its own
   tone from `annualValue` or `severity`, and still puts the money on the right;
   its one new prop is `summary`, because the two surfaces disagree about whether
   a shut row should carry the detail — see the comment on it.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   THE VERDICT, RENDERED. One sentence, the figures it rests on, and a way to act.

   NOT A CARD AND NOT A CALLOUT. It sits inside the hero card, directly under the
   number, because it is a second claim about the same money rather than a
   qualification of the first — and a claim the reader has to scroll to is a claim
   they have already formed for themselves.

   THE PROVENANCE IS THE POINT, not decoration. Every figure in this app traces to
   something checkable, and `basedOn` is that list written by the finding itself —
   "Main €90,000 @ 0%", "benchmark 2.5%". A sentence about someone's money with
   nothing under it is the shape this project refuses everywhere else.
--------------------------------------------------------------------------- */

export function VerdictLine({
  v, onNavigate, to = "insights",
}: {
  v: Verdict;
  onNavigate?: (tab: string) => void;
  /**
   * Where the money line points.
   *
   * `"insights"` on the overview, because the findings it totals are no longer
   * on that page. `"self"` on `/insights`, where they are — a link to the page
   * the reader is already on is a dead control that looks like a live one.
   */
  to?: "insights" | "self";
}) {
  const money$ = onTheTableLine(v);
  const go = () => {
    if (!v.href) return;
    // Same rule the signal rows use: an in-page anchor switches section rather
    // than navigating, so the overview keeps its scroll position.
    if (v.href.startsWith("/#") && onNavigate) onNavigate(v.href.slice(2));
    else window.location.href = v.href;
  };

  return (
    <div data-slot="verdict" className="flex flex-col gap-1.5 border-t border-border pt-3">
      <p className="text-[13.5px] leading-relaxed">
        <WithAmounts text={v.sentence} />
        {/* THE DESTINATION IS PART OF THE SENTENCE, not a button beside it. Reading
            the verdict and acting on it are one step apart, and a row of one button
            under one sentence is a call to action rather than a claim. */}
        {v.href && (
          <>
            {" "}
            <button
              type="button" onClick={go}
              className="underline decoration-dotted underline-offset-2 hover:text-foreground"
            >
              Take a look
            </button>
          </>
        )}
      </p>

      {/* THE MONEY LINE ONLY WHERE THERE IS MONEY. On a report with no monetary
          findings `totalOnTheTable` is zero, and "€0 a year on the table" beside a
          real concern reads as the concern being worthless. `verdict()` withholds
          it rather than this deciding. */}
      {(money$ || v.basedOn.length > 0) && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
          {/* THE MONEY LINE IS THE DOOR TO THE RANKED LIST, and `more` below is why
              it has to be. This figure is the SUM of findings the reader cannot see
              from here any more; a total with no way to itemise it is the one shape
              this app refuses everywhere else. On `/insights` itself it is plain
              text, because a link to the page you are on is not a link. */}
          {money$ && (to === "self"
            ? <span className="tnum"><WithAmounts text={money$} /></span>
            : (
              <Link
                href="/insights"
                className="tnum underline decoration-dotted underline-offset-2 hover:text-foreground"
              >
                <WithAmounts text={money$} />
              </Link>
            ))}
          {money$ && v.basedOn.length > 0 && <span aria-hidden>·</span>}
          {/* JOINED, AND CAPPED AT THREE. Two to four short facts read as a line; a
              bulleted list of them reads as a finding of its own. And the idle-cash
              finding names one account per entry — eight on this database, which
              wrapped to three lines of mono and stopped being provenance the moment
              it became a dump.

              TRUNCATE AND DELEGATE, which is docs/concepts/design.md §5. This used to read "the
              same finding is a row further down this page", and it was true while
              the overview carried the ranked list. It does not any more — the rows
              are on `/insights`, which is what the money line above now links to.
              So nothing is hidden and the full `basedOn` is still one click away;
              the click is a navigation rather than a scroll. `verdict()` keeps the
              whole list — a test asserts it is verbatim — because what to show is
              the view's decision and what is true is not. */}
          {v.basedOn.length > 0 && (
            <span>
              <WithAmounts text={v.basedOn.slice(0, 3).join(" · ")} />
              {v.basedOn.length > 3 && ` · +${v.basedOn.length - 3} more`}
            </span>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * The claim, without the reasoning that follows it.
 *
 * NN/g'S TRUNCATED PYRAMID, APPLIED TO A SENTENCE RATHER THAN A PANEL. The
 * first draft of this page hid `detail` entirely to win the word budget, and
 * the rows it left said "Cash earning nothing" — a label, not a finding. The
 * thing that makes a list of findings worth having is that each row is a
 * complete claim WITH ITS NUMBER IN IT, which is the one thing the comparable
 * apps all get right and this page had thrown away.
 *
 * SO THE FIRST SENTENCE STAYS AND THE REST FOLDS. `signals.ts` writes `detail`
 * as "one or two sentences: what is true and why it matters" — the first is
 * reliably the what, and it is the half that carries the figure. Splitting on
 * the sentence rather than on a character count means the row never ends
 * mid-clause, and a one-sentence detail folds to nothing rather than to an
 * ellipsis.
 */
function claim(detail: string): { first: string; rest: string } {
  const at = detail.search(/\.\s+(?=[A-Z€$£0-9])/);
  if (at === -1) return { first: detail, rest: "" };
  return { first: detail.slice(0, at + 1), rest: detail.slice(at + 1).trim() };
}

/* ---------------------------------------------------------------------------
   One finding, as a row.

   A RULE DOWN THE LEADING EDGE, IN THE FINDING'S OWN TONE, which is the device
   `Callout` already uses and argues for: the eye reads a left rule as "this
   block is of a kind" and a full outline as "this block is separate from the
   page". A ranked list is exactly a set of things of a kind, differing in
   severity — so the rule is what makes the list scannable before a word of it
   is read, and it is the one thing the ugly comparable does better than
   anything this app had.

   THE ICON STILL CARRIES THE TONE. docs/concepts/design.md is explicit that a coloured border
   alone is not an accessible signal, and that applies to a rule as much as to
   a box.
--------------------------------------------------------------------------- */

export function SignalRow({
  s, currency, onNavigate,
}: {
  s: Signal;
  currency: string;
  onNavigate?: (tab: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const tone = s.annualValue ? "pos" : SEVERITY_TONE[s.severity ?? "low"];
  const Icon = DOMAIN_ICON[s.domain];
  const { first, rest } = claim(s.detail);

  const go = () => {
    if (!s.href) return;
    if (s.href.startsWith("/#") && onNavigate) onNavigate(s.href.slice(2));
    else window.location.href = s.href;
  };

  const more = rest || s.action || s.basedOn.length > 0 || s.href;

  return (
    <div
      data-testid="signal-row"
      className="rounded-lg border-l-2 bg-surface-2 py-3 pr-3.5 pl-3"
      style={{ borderLeftColor: TONE_VAR[tone] }}
    >
      <button
        type="button"
        onClick={() => more && setOpen((v) => !v)}
        aria-expanded={more ? open : undefined}
        className="flex w-full items-start gap-2.5 text-left"
      >
        {/* THE AREA IS THE ICON'S ACCESSIBLE NAME, NOT VISIBLE TEXT: a row's words are
            already the word budget, and a mark with no name tells a screen reader nothing
            about which area the finding is from. */}
        <Icon className="mt-0.5 size-4 shrink-0" style={{ color: TONE_VAR[tone] }}
          role="img" aria-label={DOMAIN_LABEL[s.domain]} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            {/* A finding's title can carry a date the subscriptions engine wrote
                as ISO — "decide by 2026-10-29" — and the reader's date is the one
                to print. */}
            <span className="text-[13px] font-semibold"><WithAmounts text={s.title} /></span>
            {/* THE FIGURE IS THE SECOND THING READ, not the last. Right-aligned
                it lines up down the list and a reader can rank the page without
                reading any of it. */}
            <span className="ml-auto shrink-0">
              {s.annualValue
                ? (
                  <span className="text-[13px] font-semibold tnum text-[var(--pos)]">
                    <Money n={s.annualValue} currency={currency} /><span className="font-normal">/yr</span>
                  </span>
                )
                : (
                  <span
                    className="text-[10.5px] font-medium tracking-wide uppercase"
                    style={{ color: TONE_VAR[tone] }}
                  >
                    {s.severity}
                  </span>
                )}
            </span>
          </div>

          {/* The claim itself. This is the row. */}
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground"><WithAmounts text={first} /></p>
        </div>

        {more && (
          <ChevronDown
            className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180")}
            aria-hidden
          />
        )}
      </button>

      {open && more && (
        <div className="mt-2.5 flex flex-col gap-2 border-t border-border pt-2.5 pl-6.5">
          {rest && <p className="text-[12.5px] leading-relaxed text-muted-foreground"><WithAmounts text={rest} /></p>}

          {s.action && (
            <p className="text-[12.5px] leading-relaxed">
              <span className="font-medium">What to do: </span><WithAmounts text={s.action} />
            </p>
          )}

          {/* CAPPED, BECAUSE PROVENANCE THAT BECOMES A DUMP STOPS BEING
              PROVENANCE. The idle-cash finding names one account per entry;
              nine of them wrapped to three lines of grey mono and read as
              noise, which is the opposite of what a `basedOn` list is for.
              `signals.ts` sorts them largest first, so the four shown are the
              four the figure is mostly made of. */}
          {s.basedOn.length > 0 && (
            <p className="font-mono text-[11px] leading-relaxed text-muted-foreground/70">
              <WithAmounts text={s.basedOn.slice(0, 4).join(" · ")} />
              {s.basedOn.length > 4 && ` · +${s.basedOn.length - 4} more`}
            </p>
          )}

          {s.href && (
            <button
              onClick={go}
              className="flex w-fit items-center gap-1.5 text-[12px] font-medium hover:underline"
            >
              Take me there <ArrowRight className="size-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
