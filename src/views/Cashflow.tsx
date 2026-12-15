"use client";
import { Fragment, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NoData } from "@/views/NoData";
import { BudgetBar } from "@/components/charts/BudgetBar";
import { notClosed, type Pace } from "@/lib/cashflow-month";
import { BarChart3, Columns3, Table as TableIcon, Waypoints } from "lucide-react";
import { PeriodFilter } from "@/components/PeriodFilter";
import { ViewSwitch } from "@/components/ui/view-switch";
import { Stat } from "@/components/ui/stat";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { RankedBars } from "@/components/charts/RankedBars";
import { Sankey, type SankeyGroup } from "@/components/charts/Sankey";
import { SplitBar, type SplitColumn } from "@/components/cashflow/SplitBar";
import { EXPANDED_CATEGORY_CAP } from "@/components/charts/sankey-model";
import { Callout, Section } from "@/components/ui/section";
import { money, pct } from "@/lib/format";
import { Money, WithAmounts } from "@/components/ui/money";
import { SPEND_BUCKET_OPTIONS } from "@/lib/buckets";
import { budgetVariance, cashflowMetrics, foldedLeaves, leftOver, rankedLines } from "@/lib/selectors";
import { netSalesNote } from "@/lib/net-sales";
import { OWN_TRANSFER_REMEDY, ownNameSpendingNote, ownTransfersNote, type OwnNameSpend } from "@/lib/own-transfers";
import { SPEND_BUCKETS, type FinanceData, type Period, type SpendBucket } from "@/lib/schema";
import type { Nestable } from "@/lib/category-tree";
import type { Preferences } from "@/lib/preferences";
import type { MonthRef } from "@/db/rollup";

/* Spending buckets come from the registry; "surplus" is not a bucket at all —
   it is what is left, and only this view has a name for it: Left over
   (GLOSSARY.md), the figure `leftOver` computes and the Overview leads with. */
const BUCKET_COLOR: Record<SpendBucket | "surplus", string> = {
  ...(Object.fromEntries(SPEND_BUCKET_OPTIONS.map((b) => [b.value, b.color])) as Record<SpendBucket, string>),
  surplus: "var(--chart-4)",
};
/* THE CARD'S OWN WORDS FOR THE GROUPS (#117), used by all four readings so the
   same money is not "Investment" in one and "Invested" in the next. They are the
   registry's `flow` words, which the Overview's month-by-month chart reads too. */
const BUCKET_LABEL: Record<SpendBucket | "surplus", string> = {
  ...(Object.fromEntries(SPEND_BUCKET_OPTIONS.map((b) => [b.value, b.flow])) as Record<SpendBucket, string>),
  surplus: "Left over",
};
const BUCKET_NOTE: Record<SpendBucket | "surplus", string> = {
  fixed: "contractual, every month",
  invest: "to assets you own",
  variable: "all choice",
  surplus: "not given a job",
};

/** The four readings of one month. The split bar leads (#117): how much, with
 *  nothing to trace. Then flow → rank → figures: shape, magnitude, exactness. */
const VIEWS = [
  { key: "split", label: "Split", title: "Where every euro went", icon: Columns3 },
  { key: "flow", label: "Flow", title: "Income flow", icon: Waypoints },
  { key: "ranked", label: "Ranked", title: "Every category, ranked", icon: BarChart3 },
  { key: "table", label: "Figures", title: "All figures", icon: TableIcon },
] as const;

/**
 * THE MONTH TAB (ADR-0038, #106). The committed outlook and the month-by-month
 * series are the Committed and Trend tabs now (`views/CashflowCommitted.tsx`,
 * `views/CashflowTrend.tsx`); this one is a single month in full.
 */
export function Cashflow({
  data, months, period, categories, pace, closedThrough, ownNameSpending,
}: {
  data: FinanceData;
  /** Every month, with no lines — enough to label the picker. */
  months: MonthRef[];
  /** The one month this render is about, resolved from `?month=` by the page. */
  period: Period | undefined;
  /**
   * The Category tree, so a parent is drawn as its children (khipu-private#75, khipu-private#76).
   *
   * ALL THREE READINGS, not just the flow. The Sankey's ribbons, the ranked
   * bars and the Figures table are one month drawn three ways from one array;
   * a tree that reached only the first would have `Coffee` named two different
   * things on two tabs of the same card.
   *
   * A MONTH'S LINES CANNOT ANSWER THIS THEMSELVES. `period.lines` is a name, an
   * amount, a bucket and an OPTIONAL id — nothing in it says whether `Coffee`
   * is a Category or a Subcategory of one, and a chart that guessed from names
   * would be a second, disagreeing idea of what the tree is. Structurally
   * typed, so the page hands it `listCategories` and nothing here depends on
   * the database's row shape.
   */
  categories: Nestable[];
  /**
   * The month still running, as one line (`lib/cashflow-month.ts`). The page opens on
   * the last CLOSED month, so this is how the month in progress stays one click away.
   * Absent when no month is running.
   */
  pace?: Pace;
  /**
   * The last Closed month, from `baseline()`: what the picker's marker is measured
   * against. Required, with `undefined` meaning "no month is closed", so a caller that
   * forgets it fails the type check and does not mark nothing.
   */
  closedThrough: string | undefined;
  /**
   * Variable Categories this month that hold payments to the owner's own name. ADR-0029 lets
   * a Rule outrank the own-name guess, so these are discretionary spending; the page says so
   * rather than leave the Discretionary figure to read as all choice.
   */
  ownNameSpending: OwnNameSpend[];
}) {
  const router = useRouter();
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("split");
  /* THE ONE GROUP THE SANKEY HAS OPEN. Absent is two levels, which is how it
     opens: the model draws categories only for a group somebody asked for. */
  const [open, setOpen] = useState<string | undefined>(undefined);

  /* THE NAVIGATION IS WRAPPED SO THE PICKER CAN SAY IT IS WAITING. Every route
     here is `force-dynamic` and this one recomputes the rollup, so a month is a
     server round trip — which showed as nothing at all: the arrow did not move,
     the figures did not change, and the month eventually switched. A reader
     cannot tell that from a dead control, so they click again and land two
     months from where they meant to.

     `useTransition` IS THE WHOLE MECHANISM AND `loading.tsx` IS NOT. This is a
     search-param change on the route the reader is already on, so Next treats it
     as one segment re-rendering rather than a new one arriving; the segment's
     loading UI is for going somewhere, and never fires here. A transition is the
     only thing that knows this particular push is still in flight. */
  const [pending, startNavigation] = useTransition();

  /* THE MONTH IS THE URL, not `useState` over an array of all of them.
     Switching months was a client-side state change over 57 months that had
     all been serialised into the page; it is now a navigation, so a month is a
     link that survives a reload and the back button goes back a month rather
     than out of the page. `scroll: false` because the figures replace in place
     and jumping to the top would lose the reader's position in the table. */
  const setId = (id: string) => startNavigation(
    () => router.push(`/cashflow?month=${id}`, { scroll: false }),
  );
  const currency = data?.meta.currency ?? "EUR";

  // Memoised on content: the object identity changes every render, which
  // would otherwise recompute every dependent metric on each keystroke.
  const prefsJson = JSON.stringify(data?.meta.preferences ?? {});
  const prefs = useMemo(() => JSON.parse(prefsJson) as Partial<Preferences>, [prefsJson]);
  const m = useMemo(() => (period ? cashflowMetrics(period, prefs) : null), [period, prefs]);
  /* Payments to the owner's own name inside the Variable Bucket this month. They are in the
     Discretionary figure, so the tile cannot call that figure "all choice" while any exist. */
  const ownNameCount = ownNameSpending.reduce((n, i) => n + i.count, 0);
  /* THE TREE REACHES THE RANKED LIST AND THE FIGURES TABLE TOO (khipu-private#76), not only
     the Sankey. All three are one month drawn three ways, and a Category named
     `Coffee` in one reading and `Food & drinks › Coffee` in another is the same
     screen disagreeing with itself. `categories` joins the dependency list —
     without it, editing the tree would leave the ranked labels stale until the
     month changed. */
  const ranked = useMemo(
    () => (period ? rankedLines(period, categories) : []), [period, categories],
  );
  const leaves = useMemo(
    () => (period ? foldedLeaves(period, categories) : null), [period, categories],
  );
  /* THE SANKEY'S CATEGORIES ARE UNFOLDED, because its model owns the cap: fed the
     split bar's already-folded list it would rank an "Other fixed (3)" beside the
     rest and then mint a second Other. */
  const flowLeaves = useMemo(
    () => (period ? foldedLeaves(period, categories, { fixed: Infinity, invest: Infinity, variable: Infinity }) : null),
    [period, categories],
  );
  const budgets = useMemo(
    /* WITH THE TREE, because a Budget on a Parent category caps its whole area:
       the bar for `Food & drinks` has to include what `Coffee` and `Groceries`
       spent, not only what was filed on the parent itself. */
    () => (period && data?.budgets.length ? budgetVariance(period, data.budgets, categories) : []),
    [period, data?.budgets, categories],
  );
  const oneOffs = useMemo(
    () => (data?.oneOffs ?? []).filter((o) => !o.periodId || !period || o.periodId === period.id),
    [data?.oneOffs, period],
  );

  if (!period || !m || !leaves || !flowLeaves) {
    /* THE COPY USED TO BE A FIXTURE INSTRUCTION — "add a `periods` array" — which
       is the right sentence for whoever seeded the database and the wrong one for
       the reader who has just installed this and imported nothing. */
    return (
      <NoData label="Cashflow" unit="months">
        <p>
          Cashflow is built by grouping transactions into months, so there is nothing to
          group until some are imported.{" "}
          <Link href="/sources/import" className="underline">Bring a statement in</Link>, or connect
          a bank under <Link href="/sources/connections" className="underline">Connections</Link>.
        </p>
        <p>
          Nothing needs configuring first — months are derived from the transactions
          themselves, so the first import produces the first month.
        </p>
      </NoData>
    );
  }

  /* LEFT OVER IS `leftOver`'S, for a window of one Closed month: the Overview
     reads the same function, so the two cannot print different figures under one
     name. A month that spent more than it earned keeps its negative. */
  const lo = leftOver({ months: 1, moneyIn: m.netIncome, spent: m.fixed + m.variable, invested: m.invest });
  /* A COLUMN AND A SEGMENT NEED A NUMBER, and a withheld month (not reachable for a window of
     one, but the type says it can be) has none to give them: they stay at nothing here, and
     the hero beside them says why instead of printing it. The figure itself is only ever
     `lo`'s: the hero's delta read `m.surplus`, a second subtraction of the same rows. */
  const leftOverAmount = lo.kind === "known" ? lo.perMonth : 0;

  const groups: SankeyGroup[] = SPEND_BUCKETS
    .filter((b) => m[b] > 0)
    .map((b) => ({
      key: b,
      label: BUCKET_LABEL[b],
      total: m[b],
      color: BUCKET_COLOR[b],
      leaves: flowLeaves[b] ?? [],
    }));
  if (leftOverAmount > 0) {
    groups.push({
      key: "surplus",
      label: BUCKET_LABEL.surplus,
      total: leftOverAmount,
      color: BUCKET_COLOR.surplus,
      leaves: [],
    });
  }
  const columns: SplitColumn[] = [
    ...SPEND_BUCKETS.map((b) => ({
      key: b, label: BUCKET_LABEL[b], note: BUCKET_NOTE[b], color: BUCKET_COLOR[b],
      total: m[b], rows: leaves[b] ?? [],
    })),
    {
      key: "surplus", label: BUCKET_LABEL.surplus, note: BUCKET_NOTE.surplus,
      color: BUCKET_COLOR.surplus, total: leftOverAmount, rows: [],
    },
  ];

  return (
    <Page
      /* Income is the hero and the surplus is its delta, because the surplus
         IS the change in position that month — everything else on the screen
         is a decomposition of the gap between them.

         THE PERIOD PICKER RIDES IN THE HERO rather than above it. It used to
         be its own band between the committed card and the figure, so this
         page put two things ahead of its own number and the number landed at
         y=430. It is not a separate concern: it says WHICH month the figure
         describes, which is part of reading the figure. `Hero` takes children
         for exactly this — docs/concepts/design.md calls it the scope chip, from Range. */
      hero={
        <Hero
          label={`Net income · ${period.label}`}
          value={<Money n={m.netIncome} currency={currency} />}
          {...(lo.kind === "known"
            ? { delta: { amount: lo.perMonth, currency, of: lo.perMonth >= 0 ? "left over" : "drawn from reserves" } }
            : { deltaWithheld: lo.reason })}
          note={
            <>
              <Money n={m.floor} currency={currency} /> contractual · <Money n={m.invest} currency={currency} /> to assets ·{" "}
              <Money n={m.discretionary} currency={currency} /> discretionary
            </>
          }
        >
          <PeriodFilter periods={months} value={period.id} closedThrough={closedThrough} onChange={setId} pending={pending} />
        </Hero>
      }
      notices={(pace || period.coverageNote || period.netSales || period.ownTransfers || ownNameSpending.length > 0) && (
        <>
          {/* THE MONTH IN PROGRESS IS ONE LINE, NOT THE PAGE. On the third, three days of spending
              read as a month report a savings rate of nothing in red; the page opens on the last
              closed month and this line is the way to the running one. Named under the figure it
              does not qualify only because there is no figure of its own to hang it on. */}
          {pace && <PaceLine pace={pace} viewing={pace.month === period.id} currency={currency} />}
          {period.coverageNote && (
            <Callout variant={notClosed(period.id, closedThrough) ? "warn" : "info"}>
              {period.coverageNote}
            </Callout>
          )}
          {/* A MONTH THAT SOLD MORE THAN IT BOUGHT HAS NO INVESTING, and a quiet zero
              reads as a month with no trades. It is not income and not saving. */}
          {period.netSales ? (
            <Callout variant="info"><WithAmounts text={netSalesNote(period.netSales, currency)} /></Callout>
          ) : null}
          {/* MONEY THAT WENT TO OR CAME FROM AN ACCOUNT KHIPU DOES NOT HOLD is neither
              income nor spending, so the surplus and the rate are blind to it. Named
              here, where both are shown; when it is most of the month's income the
              rate tile below is withheld for it. */}
          {period.ownTransfers ? (
            <Callout variant="info"><WithAmounts text={`${ownTransfersNote(period.ownTransfers)} ${OWN_TRANSFER_REMEDY}`} /></Callout>
          ) : null}
          {/* A RULE OUTRANKS THE OWN-NAME GUESS (ADR-0029), so a Variable Category its Rule fills
              with payments to the owner's own name is counted as spending, and the Discretionary
              figure reads as choice. Named once, with a count and no amount (the rows may be in
              several currencies), and only when there is such a Category. */}
          {ownNameSpending.length > 0 ? (
            <Callout variant="info">{ownNameSpendingNote(ownNameSpending)}</Callout>
          ) : null}
        </>
      )}
      stats={<>
        {/* NO INCOME YET MEANS NO SHARE OF INCOME, and both tiles below are a
            share of it. There is no band label either, because "Below target" is
            a judgement that cannot be made from a month that has not been paid.

            THESE HAND-ROLLED THE DASH, and it was the better of the two versions
            in the app: the note carried a real reason. What it could not do was
            mark the tile as withheld, so a sweep could not tell it from a figure
            that had simply gone missing, and nothing made the next author write
            the reason at all. `Stat`'s withheld state carries both. */}
        <Stat
          label="Savings rate"
          accent={BUCKET_COLOR.invest}
          {...(!m.savingsWithheld
            ? {
              value: pct(m.savingsRate),
              tone: m.savingsBand.tone === "neg" ? "neg" as const
                : m.savingsBand.tone === "warn" ? "warn" as const : "pos" as const,
              note: <>{m.savingsBand.label} · <Money n={m.invest} currency={currency} /> to assets</>,
            }
            : {
              withheld: m.hasIncome
                ? <><WithAmounts text={m.savingsWithheld ?? ""} /> — <Money n={m.invest} currency={currency} /> still went to assets</>
                : <>no income recorded this month, so there is no share of it to take
                  — <Money n={m.invest} currency={currency} /> still went to assets</>,
            })}
        />
        <Stat
          label="Discretionary"
          accent={BUCKET_COLOR.variable}
          {...(m.hasIncome
            ? {
              value: pct(m.discretionaryPct),
              note: ownNameCount > 0
                ? <><Money n={m.discretionary} currency={currency} /> — includes {ownNameCount} own-name {ownNameCount === 1 ? "payment" : "payments"}</>
                : <><Money n={m.discretionary} currency={currency} /> — all choice</>,
            }
            : {
              withheld: <>no income recorded this month to measure it against
                — <Money n={m.discretionary} currency={currency} /> was discretionary</>,
            })}
        />
      </>}
    >
      {/* ONE CONTAINER, THREE READINGS OF THE SAME MONTH.
       *
       * These were a Sankey card, a ranked-bars card, and a <details> table
       * three screens further down — stacked, so the page was mostly the same
       * numbers drawn three ways and the reader scrolled past two of them to
       * find the one they wanted. Worse, the table was collapsed by default,
       * which is where the exact figures were.
       *
       * They answer different questions about identical data — where it went,
       * how the parts rank, what the numbers actually are — so they are views,
       * not sections. One card, and a control that says so. */}
      <Section
        title={VIEWS.find((v) => v.key === view)!.title}
        description={<>
          {view === "split" && "What each group of money took, and what was left."}
          {view === "flow" && "Where every euro came from, and where it ended up."}
          {view === "ranked" && `All ${ranked.length} lines at full detail, largest first.`}
          {view === "table" && "Every figure, grouped by bucket."}
        </>}
        actions={
          <ViewSwitch views={VIEWS} value={view} onChange={setView} label="Cashflow view" />
        }
      >
        {view === "split" && (
            <SplitBar columns={columns} cameIn={m.netIncome} sources={period.income ?? []} currency={currency} />
          )}
          {view === "flow" && <GroupPicker groups={groups} open={open} onOpen={setOpen} />}
          {view === "flow" && (
            <Sankey
              sourceLabel="Net income" sourceTotal={m.netIncome}
              sources={period.income}
              groups={groups} currency={currency} basis={m.netIncome}
              expanded={open}
            />
          )}
          {view === "ranked" && (
            <RankedBars
              currency={currency}
              /* KEYED ON `r.label`, WHICH IS WHY IT IS A PATH AND NOT A NAME.
                 `RankedBars` keys its rows by label, so two Categories that
                 render under the same string do not merely look alike — React
                 collapses them into one bar and the second one's money leaves
                 the chart without a gap where it was. `pathLabel` is what keeps
                 a `Coffee` under Food apart from a `Coffee` under Travel. */
              rows={ranked.map((r) => ({
                label: r.label,
                amount: r.amount,
                color: BUCKET_COLOR[r.bucket],
                meta: `${r.label} · ${BUCKET_LABEL[r.bucket]} — ${money(r.amount, currency)} · ${pct(r.share)} of spend`,
              }))}
            />
          )}
          {view === "table" && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="text-[11.5px] font-medium text-muted-foreground">
                <th className="border-b border-border px-2.5 py-2 text-left">Category</th>
                <th className="border-b border-border px-2.5 py-2 text-left">Bucket</th>
                <th className="border-b border-border px-2.5 py-2 text-right">Amount</th>
                <th className="border-b border-border px-2.5 py-2 text-right">% spend</th>
                <th className="border-b border-border px-2.5 py-2 text-right">% net</th>
              </tr>
            </thead>
            <tbody>
              {SPEND_BUCKETS.map((b) => {
                const rows = ranked.filter((r) => r.bucket === b);
                if (!rows.length) return null;
                const sum = rows.reduce((s, r) => s + r.amount, 0);
                return (
                  <Fragment key={b}>
                    <tr className="bg-surface-2 font-bold">
                      <td className="border-b border-border px-2.5 py-2">{BUCKET_LABEL[b]}</td>
                      <td className="border-b border-border px-2.5 py-2" />
                      <td className="border-b border-border px-2.5 py-2 text-right tnum"><Money n={sum} currency={currency} /></td>
                      <td className="border-b border-border px-2.5 py-2 text-right tnum">{share(sum, m.spend)}</td>
                      <td className="border-b border-border px-2.5 py-2 text-right tnum">{share(sum, m.netIncome)}</td>
                    </tr>
                    {rows.map((r) => (
                      <tr key={`${b}-${r.label}`}>
                        <td className="border-b border-border py-2 pr-2.5 pl-6">{r.label}</td>
                        <td className="border-b border-border px-2.5 py-2">{BUCKET_LABEL[b]}</td>
                        <td className="border-b border-border px-2.5 py-2 text-right tnum"><Money n={r.amount} currency={currency} /></td>
                        <td className="border-b border-border px-2.5 py-2 text-right tnum">{pct(r.share)}</td>
                        <td className="border-b border-border px-2.5 py-2 text-right tnum">{share(r.amount, m.netIncome)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
              <tr className="bg-surface-2 font-bold">
                <td className="border-b border-border px-2.5 py-2">Total spend</td>
                <td className="border-b border-border px-2.5 py-2" />
                <td className="border-b border-border px-2.5 py-2 text-right tnum"><Money n={m.spend} currency={currency} /></td>
                <td className="border-b border-border px-2.5 py-2 text-right tnum">100.0%</td>
                <td className="border-b border-border px-2.5 py-2 text-right tnum">{share(m.spend, m.netIncome)}</td>
              </tr>
            </tbody>
          </table>
        </div>
          )}
      </Section>

      {/* A `Callout`, not a fifth kind of notice. This was a left-bordered strip
          in a bucket colour — the only one of its shape in the app, and a chart
          colour used to mean "note" rather than to identify a series. It says
          the same thing in the shape every other note on every other page
          uses. */}
      {period.note && (
        <Callout>
          {/* Plain text from rollup.ts; WithAmounts marks the amount it
              carries so privacy mode blurs it alongside the page's figures. */}
          <WithAmounts text={period.note} />
        </Callout>
      )}

      {budgets.length > 0 && (
        <Section
          title="Budget vs actual"
          description="Categories with a stated monthly budget. Over-budget lines are listed first."
        >
          {budgets.map((b) => (
            <BudgetBar
              key={b.category} label={b.category} budget={b.monthly}
              actual={b.actual} currency={currency}
            />
          ))}
        </Section>
      )}

      {oneOffs.length > 0 && (
        <Section
          title="One-off items"
          description="Excluded from the monthly figures above — they distort a run-rate."
        >
          <RankedBars
            currency={currency}
            rows={oneOffs
              .slice()
              .sort((a, b) => b.amount - a.amount)
              .map((o) => ({
                label: o.label,
                amount: o.amount,
                color: "var(--muted-foreground)",
                meta: o.note ? `${o.label} — ${money(o.amount, currency)} · ${o.note}` : undefined,
              }))}
          />
        </Section>
      )}
    </Page>
  );
}

/** A share of a total that may be zero. Absent, rather than 0% or Infinity%. */
function share(part: number, whole: number) {
  return whole > 0 ? pct((part / whole) * 100) : "—";
}

/**
 * The month running today, as a sentence. TWO SHAPES: viewing some other month, it states the
 * pace and links to the running one; viewing the running month itself, it says so, because the
 * figures above are part of a month and a reader arriving by URL should not take them for all of it.
 *
 * A PROJECTION ONLY FROM `PACE_MIN_DAY`. Before then the line says what was spent and that it is
 * too early to scale; `soFar` is a fact on every day, `projected` is an extrapolation.
 */
function PaceLine({ pace, viewing, currency }: { pace: Pace; viewing: boolean; currency: string }) {
  if (viewing) {
    return (
      <Callout variant="info">
        {pace.label} is still running, day {pace.day} of {pace.daysInMonth}: these figures are
        part of a month, and the savings rate and discretionary share are not a month&apos;s yet.
      </Callout>
    );
  }
  return (
    <Callout variant="info">
      {pace.label} so far: <Money n={pace.soFar} currency={currency} /> discretionary by day {pace.day}
      {pace.projected !== undefined ? (
        <>
          , on course for <Money n={pace.projected} currency={currency} />
          {pace.typical !== undefined && <> against a typical <Money n={pace.typical} currency={currency} /></>}
        </>
      ) : ", too early to project the month"}
      .{" "}
      <Link href={`/cashflow?month=${pace.month}`} className="underline">Open {pace.label}</Link>
    </Callout>
  );
}

/**
 * The Sankey's groups, which are also its one control: pressing a group opens
 * its categories and closes the one that was open (#117). A group with no
 * categories to show, Left over, is a legend entry and not a button.
 *
 * `aria-pressed`, as `ViewSwitch` does, for the same reason: these are toggles
 * over one chart, not tabs with panels.
 */
function GroupPicker(
  { groups, open, onOpen }: { groups: SankeyGroup[]; open: string | undefined; onOpen: (key: string | undefined) => void },
) {
  return (
    <div className="flex flex-col gap-1.5 pt-1">
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px]">
        {groups.map((g) => {
          const swatch = <span className="size-2.5 rounded-[2px]" style={{ background: g.color }} />;
          return g.leaves.length === 0 ? (
            <span key={g.key} className="inline-flex items-center gap-1.5 text-muted-foreground">{swatch}{g.label}</span>
          ) : (
            <button
              key={g.key} type="button" data-slot="sankey-group" aria-pressed={open === g.key}
              onClick={() => onOpen(open === g.key ? undefined : g.key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 transition-colors ${
                open === g.key ? "bg-surface-2 text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {swatch}{g.label}
            </button>
          );
        })}
      </div>
      <p className="text-[12px] text-muted-foreground">
        Open a group to see its categories: the {EXPANDED_CATEGORY_CAP} largest, and the rest as Other.
      </p>
    </div>
  );
}
