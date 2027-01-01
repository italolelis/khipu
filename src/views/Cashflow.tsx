"use client";
import { Fragment, useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NoData } from "@/views/NoData";
import { BudgetBar } from "@/components/charts/BudgetBar";
import { notClosed, type Pace } from "@/lib/cashflow-month";
import { PeriodFilter } from "@/components/PeriodFilter";
import { ViewSwitch } from "@/components/ui/view-switch";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { RankedBars } from "@/components/charts/RankedBars";
import { Sankey, type SankeyGroup } from "@/components/charts/Sankey";
import { GroupBars, type MoneyGroup } from "@/components/cashflow/GroupBars";
import { MonthColumns } from "@/components/charts/MonthColumns";
import { EXPANDED_CATEGORY_CAP } from "@/components/charts/sankey-model";
import { Callout, Section } from "@/components/ui/section";
import { OTHER_COLOR, TONE_TEXT } from "@/components/ui/tone";
import { Swatch } from "@/components/charts/PartsBar";
import { cn } from "@/lib/utils";
import { pct } from "@/lib/format";
import { Money, WithAmounts } from "@/components/ui/money";
import { LEFT_OVER, SPEND_BUCKET_OPTIONS } from "@/lib/buckets";
import type { FlowMonth } from "@/lib/overview-charts";
import { budgetVariance, cashflowMetrics, foldedLeaves, leftOver, rankedLines } from "@/lib/selectors";
import { netSalesNote } from "@/lib/net-sales";
import { OWN_TRANSFER_REMEDY, ownTransfersNote } from "@/lib/own-transfers";
import { SPEND_BUCKETS, type FinanceData, type Period, type SpendBucket } from "@/lib/schema";
import type { Nestable } from "@/lib/category-tree";
import type { Preferences } from "@/lib/preferences";
import type { MonthRef } from "@/db/rollup";

/* Spending buckets come from the registry; "surplus" is not a bucket at all —
   it is what is left, and only this view has a name for it: Left over
   (GLOSSARY.md), the figure `leftOver` computes and the Overview leads with. */
const BUCKET_COLOR: Record<SpendBucket | "surplus", string> = {
  ...(Object.fromEntries(SPEND_BUCKET_OPTIONS.map((b) => [b.value, b.color])) as Record<SpendBucket, string>),
  surplus: LEFT_OVER.color,
};
/* THE CARD'S OWN WORDS FOR THE GROUPS (#117), used by all three readings so the
   same money is not "Investment" in one and "Invested" in the next. They are the
   registry's `flow` words, which the Overview's month-by-month chart reads too. */
const BUCKET_LABEL: Record<SpendBucket | "surplus", string> = {
  ...(Object.fromEntries(SPEND_BUCKET_OPTIONS.map((b) => [b.value, b.flow])) as Record<SpendBucket, string>),
  surplus: LEFT_OVER.label,
};

/** The three readings of one month. Bars lead (#117): how much and of what, with nothing to
 *  trace. Then the cords, for the shape of it, and the table for exactness. */
const VIEWS = [
  { key: "bars", label: "Bars" },
  { key: "cords", label: "Cords" },
  { key: "table", label: "Table" },
] as const;

/**
 * THE MONTH TAB (ADR-0038, #106). The committed outlook and the month-by-month
 * series are the Committed and Trend tabs now (`views/CashflowCommitted.tsx`,
 * `views/CashflowTrend.tsx`); this one is a single month in full.
 */
export function Cashflow({
  data, months, period, categories, pace, closedThrough, around = [],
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
  /** Twelve months with this one among them, oldest first: what the month is read against, and how it is picked. */
  around?: FlowMonth[];
}) {
  const router = useRouter();
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("bars");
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
  /* THE TREE REACHES THE RANKED LIST AND THE FIGURES TABLE TOO (khipu-private#76), not only
     the Sankey. All three are one month drawn three ways, and a Category named
     `Coffee` in one reading and `Food & drinks › Coffee` in another is the same
     screen disagreeing with itself. `categories` joins the dependency list —
     without it, editing the tree would leave the ranked labels stale until the
     month changed. */
  const ranked = useMemo(
    () => (period ? rankedLines(period, categories) : []), [period, categories],
  );
  /* THE SANKEY'S CATEGORIES ARE UNFOLDED, because its model owns the cap: fed an
     already-folded list it would rank an "Other fixed (3)" beside the rest and then
     mint a second Other. */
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

  if (!period || !m || !flowLeaves) {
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
  /* A GROUP NEEDS A NUMBER, and a withheld month (not reachable for a window of
     one, but the type says it can be) has none to give them: they stay at nothing here, and
     the hero above them says why instead of printing it. */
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
  /* WHAT THE GROUP IS A SHARE OF, under its total. These were two tiles above the card, a
     savings rate and a discretionary share, each a second figure for a group that is
     drawn below. NO INCOME MEANS NO SHARE OF INCOME, and no judgement either: "Below
     target" cannot be said of a month that has not been paid, so the reason stands where
     the share would. */
  const ofIncome = (n: number) => <span className="tnum">{pct(n, 0)} of income</span>;
  const none = "No income recorded this month, so there is no share of it to take.";
  const notes: Record<SpendBucket, ReactNode> = {
    fixed: m.hasIncome ? ofIncome(m.floorPct) : none,
    variable: m.hasIncome ? ofIncome(m.discretionaryPct) : none,
    invest: !m.hasIncome ? none
      : m.savingsWithheld ? <WithAmounts text={m.savingsWithheld} />
        : <>{ofIncome(m.savingsRate)}, <span className={TONE_TEXT[m.savingsBand.tone]}>{m.savingsBand.label.toLowerCase()}</span></>,
  };
  const moneyGroups: MoneyGroup[] = [
    /* IN THE ORDER OF THE CORDS AND THE COLUMNS, not the registry's: fixed, then what was
       chosen, then what was kept. */
    ...(["fixed", "variable", "invest"] as const).filter((b) => m[b] !== 0).map((b) => ({
      key: b, label: BUCKET_LABEL[b], color: BUCKET_COLOR[b], total: m[b], note: notes[b],
      rows: ranked.filter((r) => r.bucket === b).map((r) => ({ name: r.label, amount: r.amount })),
    })),
    ...(lo.kind === "known" ? [{
      key: "surplus", label: BUCKET_LABEL.surplus, color: BUCKET_COLOR.surplus, total: lo.perMonth,
      note: lo.perMonth < 0 ? "More went out than came in, so it was paid from what you already had."
        : "Neither spent nor invested.",
      rows: lo.perMonth > 0 ? [{ name: "No job yet", amount: lo.perMonth }] : [],
    }] : []),
  ];
  const [monthName] = period.label.split(" ");
  const inWindow = around.some((x) => x.month === period.id);
  const sources = period.income ?? [];

  return (
    <Page
      /* LEFT OVER IS THE HERO HERE TOO (ADR-0048). The tab opened on net income with the
         surplus as its delta, and the Overview and the Trend tab on Left over: three pages
         about one subtraction and two different ends of it in 64px. Income is the first
         word of the sentence under it.

         THE PERIOD PICKER RIDES WITH THE HERO rather than above it: it says WHICH month
         the figure describes, which is part of reading the figure. Under it and not beside
         its label, because the columns have the other two thirds of the row. */
      hero={
        <div className="flex flex-col items-start gap-5">
          {lo.kind === "known" ? (
            <Hero
              label={`Left over in ${period.label}`}
              value={<Money n={lo.perMonth} currency={currency} />}
              note={<>
                <Money n={m.netIncome} currency={currency} /> came in. You spent{" "}
                <Money n={m.fixed + m.variable} currency={currency} /> and invested <Money n={m.invest} currency={currency} />.
              </>}
            />
          ) : <Hero label={`Left over in ${period.label}`} withheld={lo.reason} />}
          <PeriodFilter periods={months} value={period.id} closedThrough={closedThrough} onChange={setId} pending={pending} />
        </div>
      }
      /* THE MONTH AMONG ITS NEIGHBOURS, each column a link to its own month. */
      asideWide
      aside={around.length > 1 && (
        <div className={cn("transition-opacity", pending && "opacity-50")}>
          <MonthColumns months={around} currency={currency} height={172}
            selected={inWindow ? period.id : undefined} hrefOf={(id) => `/cashflow?month=${id}`} />
        </div>
      )}
      notices={(pace || period.coverageNote || period.netSales || period.ownTransfers) && (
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
              share of it that went to investing is withheld below. */}
          {period.ownTransfers ? (
            <Callout variant="info"><WithAmounts text={`${ownTransfersNote(period.ownTransfers)} ${OWN_TRANSFER_REMEDY}`} /></Callout>
          ) : null}
        </>
      )}
    >
      {/* ONE CONTAINER, THREE READINGS OF THE SAME MONTH. They answer different questions
          about identical data (how much and of what, what shape, the exact figures), so
          they are views and not sections: one card, and a control that says so. */}
      <Section
        title={`Where ${monthName} went`}
        description={<>
          {/* WHO PAID, named only when there are several: one payer is the total again. */}
          {sources.length > 1 && (
            <span data-slot="income-sources" data-record className="mb-1 block">
              Came in from {sources.map((s, i) => (
                <Fragment key={s.source}>
                  {i > 0 && (i === sources.length - 1 ? " and " : ", ")}
                  {s.source} <span className="font-semibold text-foreground"><Money n={s.amount} currency={currency} /></span>
                </Fragment>
              ))}.
            </span>
          )}
          {view === "bars" && "Every bar is on one scale, so rent and coffee can be compared."}
          {view === "cords" && "Where every euro came from, and where it ended up."}
          {view === "table" && "Every figure, by group."}
        </>}
        actions={
          <ViewSwitch views={VIEWS} value={view} onChange={setView} label="Cashflow view" />
        }
      >
          {view === "bars" && <GroupBars groups={moneyGroups} currency={currency} />}
          {view === "cords" && <GroupPicker groups={groups} open={open} onOpen={setOpen} />}
          {view === "cords" && (
            <Sankey
              sourceLabel="Money in" sourceTotal={m.netIncome}
              sources={period.income}
              groups={groups} currency={currency} basis={m.netIncome}
              expanded={open}
            />
          )}
          {view === "table" && <Figures ranked={ranked} spend={m.spend} income={m.netIncome} currency={currency} />}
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
          title={budgetTitle(budgets)}
          description="Categories with a monthly budget, those over it first. The gap in each bar is the budget."
        >
          <div className="mt-2 grid gap-x-16 gap-y-5 lg:grid-cols-2">
            {budgets.map((b) => (
              <BudgetBar
                key={b.category} label={b.category} budget={b.monthly}
                actual={b.actual} currency={currency}
              />
            ))}
          </div>
        </Section>
      )}

      {oneOffs.length > 0 && (
        <Section
          title="One-off items"
          description="Left out of the figures above, because they would distort a run-rate."
        >
          <RankedBars
            currency={currency}
            rows={oneOffs
              .slice()
              .sort((a, b) => b.amount - a.amount)
              .map((o) => ({
                label: o.label,
                amount: o.amount,
                color: OTHER_COLOR,
                meta: o.note,
              }))}
          />
        </Section>
      )}

      {/* WHERE THE MONTH CAME FROM, at the foot and in words. It was a notice under the figure,
          which is where a page says something is wrong, and nothing here is. */}
      {period.builtFrom && <p data-slot="built-from" className="text-sm text-muted-foreground">{period.builtFrom}</p>}
    </Page>
  );
}

/** What the budgets say, counted: the number over, or that none is. */
function budgetTitle(budgets: Array<{ monthly: number; actual: number }>) {
  const over = budgets.filter((b) => b.actual > b.monthly).length;
  return over === 0 ? (budgets.length === 1 ? "The one budget was kept" : `All ${budgets.length} budgets were kept`)
    : `${over} of ${budgets.length} ${budgets.length === 1 ? "budget" : "budgets"} went over`;
}

/** Every line of the month, grouped as the bars are, with its share of spending and of income. */
function Figures({ ranked, spend, income, currency }: {
  ranked: ReturnType<typeof rankedLines>; spend: number; income: number; currency: string;
}) {
  const cell = "py-3 pl-4 text-right whitespace-nowrap tnum";
  const row = (key: string, name: ReactNode, amount: number, strong = false) => (
    <tr key={key} className={cn("border-b border-border", strong && "font-semibold")}>
      <td className={cn("py-3", !strong && "pl-5")}>{name}</td>
      <td className={cell}><Money n={amount} currency={currency} /></td>
      <td className={cn(cell, !strong && "text-muted-foreground")}>{share(amount, spend)}</td>
      <td className={cn(cell, !strong && "text-muted-foreground", "max-sm:hidden")}>{share(amount, income)}</td>
    </tr>
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-base">
        <thead>
          <tr className="border-b border-border text-sm text-muted-foreground">
            <th className="py-2 text-left font-medium">Category</th>
            <th className="py-2 pl-4 text-right font-medium">Amount</th>
            <th className="py-2 pl-4 text-right font-medium">Of spending</th>
            <th className="py-2 pl-4 text-right font-medium max-sm:hidden">Of income</th>
          </tr>
        </thead>
        <tbody>
          {(["fixed", "variable", "invest"] as const).map((b) => {
            const rows = ranked.filter((r) => r.bucket === b);
            if (!rows.length) return null;
            return (
              <Fragment key={b}>
                {row(b, BUCKET_LABEL[b], rows.reduce((s, r) => s + r.amount, 0), true)}
                {rows.map((r) => row(`${b}-${r.label}`, r.label, r.amount))}
              </Fragment>
            );
          })}
          {row("total", "All that went out", spend, true)}
        </tbody>
      </table>
    </div>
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
        part of a month, and its shares of income are not a month&apos;s yet.
      </Callout>
    );
  }
  return (
    <Callout variant="info">
      {pace.label} so far: <Money n={pace.soFar} currency={currency} /> of day-to-day spending by day {pace.day}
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
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-base">
        {groups.map((g) => {
          const swatch = <Swatch color={g.color} />;
          return g.leaves.length === 0 ? (
            <span key={g.key} className="inline-flex items-center gap-2 px-2">{swatch}{g.label}</span>
          ) : (
            <button
              key={g.key} type="button" data-slot="sankey-group" aria-pressed={open === g.key}
              onClick={() => onOpen(open === g.key ? undefined : g.key)}
              className={cn("inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-3 transition-colors",
                open === g.key ? "bg-accent font-medium" : "hover:bg-accent")}
            >
              {swatch}{g.label}
            </button>
          );
        })}
      </div>
      <p className="text-base text-muted-foreground">
        Open a group to see its categories: the {EXPANDED_CATEGORY_CAP} largest, and the rest as Other.
      </p>
    </div>
  );
}
