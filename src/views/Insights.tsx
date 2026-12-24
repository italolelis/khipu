"use client";
import { useState, useTransition } from "react";
import { AlertTriangle, ArrowRight, Check, Clock, Gift, Loader2, RefreshCw, Sparkles } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { Hero } from "@/components/ui/hero";
import { Group } from "@/components/ui/group";
import { Advice, planParts, planSummary } from "@/components/insights/Advice";
import { refreshAdvice } from "@/app/advice/actions";
import { SignalRow } from "@/components/insights/SignalRow";
import { Money, WithAmounts } from "@/components/ui/money";
import { Section } from "@/components/ui/section";
import type { CachedAdvice } from "@/lib/ai/advice";
import type { Signal, SignalReport } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   Everything worth doing, in one place, ranked by what it is worth.

   WHY THIS ROUTE EXISTS. The `Assist` contract settled WHERE a model's output
   may sit — below the figures, one shape, one per page — and nothing ever
   settled HOW MANY. So the app grew twenty AI-touching surfaces across eight of
   its seventeen routes, each individually well-behaved, and the count was the
   defect. `/budget` records the cost in `OVER_BUDGET`: 23 of its 219 above-fold
   words are the `Assist` promise `docs/concepts/design.md` makes mandatory.

   THE RULE THE SPLIT RESTS ON. An affordance that WRITES to the reader's data
   belongs to the page that owns that data — proposing a budget, filling in a
   notice period, researching a valuation. That is work removed, and it is the
   Copilot Money case `docs/concepts/design.md` § 1 admires. An affordance that only OBSERVES
   has no claim on a page about one number, and lands here.

   THE ENGINE WAS ALREADY BUILT AND ALREADY BURIED. `lib/signals.ts` has
   produced ranked deterministic findings — each with a detail, a suggested
   action, an annual value or a severity, and a `basedOn` list so any claim can
   be checked — since the overview was rebuilt. They rendered as two sections at
   the BOTTOM of `/`, shut, under the onboarding card. Nothing here is a new
   kind of finding; they have a surface now.

   AND A MODEL STILL DOES NOT DO ARITHMETIC. Every figure on this page is
   computed in TypeScript. `Advice` orders, merges and explains them, in the one
   `assist` slot, below the number — and with no key configured the page is
   whole without it.
--------------------------------------------------------------------------- */

/**
 * How many monetary findings open with the page.
 *
 * A SURFACE WITH NO PAGE SIZE HAS NO LENGTH — IT HAS YOUR DATA'S LENGTH, which
 * is `AGENTS.md`'s wording and the reason two category trees crossed the scroll
 * ceiling when the owner added four categories. This list grows with how much
 * is wrong, so it needs a bound rather than a hope.
 */
const OPEN_ROWS = 6;

/** How long ago the plan was written, in the shortest honest form. */
const ago = (seconds: number) => {
  const mins = Math.floor((Date.now() / 1000 - seconds) / 60);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

export function Insights({ report, advice, aiConnected, wrappedYears = [] }: {
  report: SignalReport;
  advice: CachedAdvice | null;
  aiConnected: boolean;
  /** Each open Wrapped year, newest first (#161, `getWrappedYears`). Empty before 2026 opens. */
  wrappedYears?: { year: number; wrapped: boolean }[];
}) {
  /* THE PAGE OWNS THE ONE MODEL CALL, which is the change this arrangement is
     for. `Rethink` used to sit in the plan's own header, so it read as applying
     to that block — and since the portfolio review folded in it rewrites every
     word a model wrote on this route. A control whose scope is the page belongs
     to the page. */
  const [cached, setCached] = useState(advice);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  const rethink = () => start(async () => {
    setError(null);
    const r = await refreshAdvice();
    if (r.ok) { setCached(r.cached); setDone(Date.now()); }
    else setError(r.message);
  });

  const plan = planParts(cached);
  const c = report.currency;

  /* ONE CONTROL, BESIDE THE FIGURE. `Hero` puts its children opposite the label,
     which is the page's own top-right — the position a reader already reads as
     "this acts on the page" rather than on whichever block it happens to sit in.

     THE DOCUMENTED RULE FOR THIS SLOT IS NARROWER THAN THIS USE, and the
     deviation is deliberate rather than unnoticed. `docs/concepts/design.md`: "a control that
     says WHICH figure this is — a month picker, a scope chip — goes inside the
     hero, because it is part of reading the number". Rethink does not select a
     figure. What the rule is defending is that nothing PRECEDES the figure and
     that the hero card holds a claim with its caveats; a right-aligned action
     on the label row does neither. It sat in the plan's header for two rounds
     and read, correctly, as applying to the plan alone — which stopped being
     true when the portfolio review folded into the same call.

     THE `Assist` CONTRACT'S OTHER HALF IS KEPT. What matters there is that an
     AI control states its consequences before it is pressed and degrades to a
     pointer when no model is configured, not where the button sits: the promise
     is the group's `summary`, and with no key the group says to connect one. */
  const Rethink = () => (
    <Button
      size="sm" variant="outline"
      disabled={pending || !aiConnected}
      onClick={rethink}
      title={cached
        ? "Rewrites the plan and the holdings read. Your data is not changed."
        : "Writes a plan from the findings below. Your data is not changed."}
    >
      {pending ? <Loader2 className="size-3.5 animate-spin" />
        : done && Date.now() - done < 3000 ? <Check className="size-3.5 text-[var(--pos)]" />
        : <RefreshCw className="size-3.5" />}
      {cached ? "Rethink" : "Generate"}
    </Button>
  );
  /* THE VERDICT IS THE WHOLE REPORT'S, not the part left after the plan. It is
     the top-ranked finding either way, and a page whose headline sentence
     changed depending on whether a model had run would be two different claims
     about one set of numbers. */
  /* NO VERDICT LINE HERE, AND THAT IS THE ONE PLACE THIS PAGE MUST NOT HAVE
     ONE. `verdict()` returns the top-ranked finding's own sentence — and on
     this page the top-ranked finding is the first row, six lines below. With a
     single monetary finding the screen said the same thing three times: the
     hero note, the verdict, and the row. The overview keeps it, because there
     the ranked list is a navigation away and the sentence is the only claim on
     the page. */

  /* WHICH FINDINGS THE PLAN ALREADY SPEAKS FOR.
     This bookkeeping came with `Advice` from the overview and it is not
     incidental — it is the reason that page stopped repeating itself. The first
     version printed the model's plan and then printed the same findings
     underneath as full rows: "Move the idle cash" as action two, then
     "Cash earning nothing" as its own panel. Saying a thing twice makes a reader
     trust it less, not more.

     PUTTING `Advice` AND THE ROWS ON ONE PAGE RECREATES THAT EXACT RISK, so the
     dedup moves with them rather than being left behind on a page that no longer
     has either half. A stale plan speaks for nothing — its actions describe
     figures that have since moved — so it is dropped before the ids are read,
     which is the same test the overview applied.

     AND THE IDS ARE TRUSTWORTHY NOW. `advice.ts` § groundAdvice drops any id the
     report does not contain before the payload is stored, so an action can no
     longer claim to cover a finding that was never made. */
  const covered = new Set(
    (cached?.stale ? [] : cached?.advice.actions ?? []).flatMap((a) => a.signals ?? []),
  );
  const uncovered = (list: Signal[]) => list.filter((s) => !covered.has(s.id));
  const coveredCount = [...report.worthMoney, ...report.worthAttention]
    .filter((s) => covered.has(s.id)).length;

  const money$ = uncovered(report.worthMoney);
  const attention = uncovered(report.worthAttention);

  const shown = money$.slice(0, OPEN_ROWS);
  const rest = money$.slice(OPEN_ROWS);
  /* THE SAME BOUND ON THE OTHER LIST, WHICH WAS MISSING AND SHOWED. Measured
     against the real database this ran to FOURTEEN rows — "twelve amber badges
     is not advice", rendered. Four data problems and a runway shortfall are a
     page; fourteen is a list nobody triages. */
  const attentionShown = attention.slice(0, OPEN_ROWS);
  const attentionRest = attention.slice(OPEN_ROWS);

  return (
    <Page
      /* THE HERO COUNTS THE WHOLE REPORT, not the remainder. A finding the plan
         speaks for is still money on the table — it has been explained, not
         collected — and a headline that shrank when a model ran would be the
         app disagreeing with itself about what is owed. Only the LIST below
         drops what is already covered. */
      hero={
        report.worthMoney.length > 0
          ? (
            <Hero
              label="On the table"
              value={<Money n={report.totalOnTheTable} currency={c} />}
              note={`a year across ${report.worthMoney.length} `
                + `finding${report.worthMoney.length === 1 ? "" : "s"}`
                + (report.worthAttention.length
                  ? ` · ${report.worthAttention.length} more worth a look` : "")}
            >
              <Rethink />
            </Hero>
          )
          : report.worthAttention.length > 0
            ? (
              /* NOT €0. `verdict.ts` names this trap: the total is the sum of the
                 MONETARY findings, so on a report that has only concerns it is
                 zero — and "€0 on the table" printed above a real concern reads
                 as the concern being worthless. A withheld figure says which
                 question has no honest answer, which is the same union `Stat`
                 carries everywhere else. */
              <Hero
                label="On the table"
                withheld={`nothing found carries an honest annual value — `
                  + `${report.worthAttention.length} `
                  + `finding${report.worthAttention.length === 1 ? " is" : "s are"} `
                  + `ranked by severity instead`}
              >
                <Rethink />
              </Hero>
            )
            : (
              /* AND HERE €0 IS THE RIGHT ANSWER, because the verdict under it
                 says so out loud. An all-clear that renders nothing is a page
                 that looks broken; silence means "not checked" nowhere. */
              <Hero label="On the table" value={<Money n={0} currency={c} />} note="nothing outstanding">
                <Rethink />
              </Hero>
            )
      }
    >
      {/* THE PLAN, AS A GROUP RATHER THAN A CARD.
          `Page`'s `assist` slot held this and the slot is still the right idea
          — AI below the figures, one per page — but the SHAPE it was rendered
          in was a `Section`, so the page stacked four panels of equal weight
          and said "these are peers" about a figure, a plan and two lists.
          `docs/concepts/design.md`: one real card per page. */}
      {(aiConnected || cached) && (
        <Group
          icon={Sparkles}
          label="What to do next"
          meta={
            <>
              {plan.actionCount > 0 && (
                <span className="text-[12px] text-muted-foreground">
                  {plan.actionCount} action{plan.actionCount === 1 ? "" : "s"}
                  {plan.urgent > 0 && <> · <span className="text-foreground">{plan.urgent} now</span></>}
                  {plan.findings.length > 0 && <> · {plan.findings.length} on the portfolio</>}
                </span>
              )}
              {cached && (
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Clock className="size-3" /> {ago(cached.generatedAt)}
                  {cached.model && ` · ${cached.model.split("/").pop()}`}
                </span>
              )}
              {cached?.stale && (
                <Badge variant="outline" className="border-[var(--chart-4)]/50 text-[var(--chart-4)]">
                  figures have moved
                </Badge>
              )}
            </>
          }
          collapsible defaultOpen={false}
          summary={<WithAmounts text={planSummary(cached, aiConnected)} />}
        >
          <Advice cached={cached} error={error} />
        </Group>
      )}

      {coveredCount > 0 && (
        <p className="text-[12px] text-muted-foreground">
          {coveredCount} finding{coveredCount === 1 ? " is" : "s are"} already covered by the plan
          above and not repeated here.
        </p>
      )}

      {money$.length > 0 && (
        <Group
          label="Worth money"
          /* THE TOTAL IS THE HERO AND IS NOT REPRINTED HERE. It was, and with
             one finding the same figure appeared three times above the fold —
             hero, group heading, row. A count is what this heading can say that
             the figure above it cannot. */
          meta={
            <span className="text-[12px] text-muted-foreground">
              {money$.length} finding{money$.length === 1 ? "" : "s"}
            </span>
          }
        >
          {/* `summary={false}` — the detail is one chevron away rather than
              eight paragraphs deep. See the prop's own comment: with it, this
              route measures about 240 words above the fold against a budget of
              160, and `OVER_BUDGET` argues a third exemption should not be
              granted. */}
          {shown.map((s) => <SignalRow key={s.id} s={s} currency={c} />)}

          {rest.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[12px] text-muted-foreground hover:text-foreground">
                {rest.length} more
              </summary>
              <div className="mt-2 flex flex-col gap-2">
                {rest.map((s) => <SignalRow key={s.id} s={s} currency={c} />)}
              </div>
            </details>
          )}
        </Group>
      )}

      {attention.length > 0 && (
        <Group
          label="Worth a look" icon={AlertTriangle} iconTone="warn"
          /* OPEN, AND ON THIS DATABASE IT IS MOST OF THE PAGE. Shut it was a
             header and a count — and with one monetary finding, hiding the
             other fourteen left a route whose entire visible content was a
             single row. The bound above is what makes opening it safe: six
             rows, then a disclosure. A count with nothing under it is not a
             finding, it is a promise of one. */
          collapsible defaultOpen
          /* THE COUNT ALONE. The heading used to carry "no honest euro value,
             so ranked by how much they matter" — true, and an explanation of
             the app's taxonomy rather than a fact about this reader's money. It
             cost nine words above the fold on every visit to say something the
             absence of a figure on every row already says. */
          meta={<span className="text-[12px] text-muted-foreground">{attention.length}</span>}
        >
          {attentionShown.map((s) => <SignalRow key={s.id} s={s} currency={c} />)}

          {attentionRest.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[12px] text-muted-foreground hover:text-foreground">
                {attentionRest.length} more
              </summary>
              <div className="mt-2 flex flex-col gap-2">
                {attentionRest.map((s) => <SignalRow key={s.id} s={s} currency={c} />)}
              </div>
            </details>
          )}
        </Group>
      )}

      {/* WHICH HALF OF THIS PAGE A BUTTON CAN CHANGE.
          `Rethink` sits beside the figure and rewrites every word a model wrote
          on this route — the plan and the holdings read, which are one call
          since they were folded together. It does not touch the findings, and
          that is not a gap: they are recomputed from the database on every
          visit, so a control for them would be a no-op that looks like a
          feature.

          SAID OUT LOUD RATHER THAN LEFT TO BE INFERRED. A reader who cannot
          tell which figures are live and which were written five days ago has
          to distrust all of them — and this page prints a staleness badge on
          one half precisely because that distinction is worth making. Stating
          it once, at the foot, is cheaper than a caveat on every section. */}
      {(money$.length > 0 || attention.length > 0 || coveredCount > 0) && (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          Findings are recomputed from your data every time you open this page, so they are
          never stale. The plan and the holdings read are written by a model from those same
          findings — <span className="text-foreground">Rethink</span> rewrites both, and
          nothing else on this page changes.
        </p>
      )}

      {/* WRAPPED, ONE ROW PER OPEN YEAR (#161, proposal § 12). Last on the page: it is the
          way back to a story, not a finding, and the words above the fold stay the
          findings'. Nothing at all before the first year opens, so the feature stays a
          surprise until its day. */}
      {wrappedYears.length > 0 && (
        <Group label="Wrapped" icon={Gift}>
          <ul data-slot="wrapped-years" className="flex flex-col gap-1.5">
            {wrappedYears.map((w) => (
              <li key={w.year}>
                <Link href={`/insights/wrapped/${w.year}`}
                  className="flex items-center gap-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px] hover:bg-muted">
                  <span className="font-medium tnum">{w.year}</span>
                  <span className="text-muted-foreground">{w.wrapped ? "Wrapped" : "Ready to wrap"}</span>
                  <ArrowRight className="ml-auto size-3.5 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Group>
      )}

      {money$.length === 0 && attention.length === 0 && coveredCount === 0 && (
        <Section title="Nothing outstanding">
          <p className="py-4 text-center text-[13px] text-muted-foreground">
            Everything reconciles, the portfolio is priced, and no cash is sitting idle.
          </p>
        </Section>
      )}
    </Page>
  );
}
