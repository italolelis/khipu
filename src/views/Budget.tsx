"use client";
import { Fragment, startTransition, useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { ProposeBudgets } from "@/components/budget/ProposeBudgets";
import { Callout, Empty, Section } from "@/components/ui/section";
import { TONE_VAR } from "@/components/ui/tone";
import { acceptBudgets, saveBudget } from "@/app/categories/budget-actions";
import { bucketColor, bucketLabel, isSpend } from "@/lib/buckets";
import { Money, WithAmounts } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import { PARENTS_PER_PAGE, pageByTopLevel } from "@/lib/category-tree";
import { isCapped, plannedTotal, unbudgetedTypical, unplannedMonthly } from "@/lib/budget-limits";
import { sortRows, type Row } from "@/lib/budget-rows";
import { PlannedBar } from "@/components/budget/PlannedBar";
import { Button } from "@/components/ui/button";
import type { BudgetPrefillRow, BudgetSummary, CategoryStats } from "@/lib/categories";
import type { CategoryRow } from "@/lib/categories";
import type { BudgetPressure } from "@/lib/planning";
import { Hero } from "@/components/ui/hero";
import { NumberInput } from "@/components/ui/number-input";
import { Stat } from "@/components/ui/stat";
import { currencySymbol } from "@/lib/format";
import { budgetEdit } from "@/lib/budget-edit";
import { useRefresh } from "@/lib/use-refresh";
import { Page } from "@/components/ui/page";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle } from "lucide-react";

/* ---------------------------------------------------------------------------
   A budget is a destination, not a setting.

   IT HAS MOVED TWICE, and the second move is the one that was right. It began
   inside Settings → Categories & rules, three clicks down and filed beside the
   rules engine. That is the wrong neighbourhood: rules are configuration, set
   once and forgotten, whereas a budget is read every month and edited whenever
   life changes. Then it went to the foot of Cashflow, which was closer — same
   categories, same buckets — but still wrong, because Cashflow answers "what
   happened" for ONE PAST MONTH and a budget is a standing plan with no month
   attached. Sitting under a month picker it looked like it belonged to July.

   So it is its own tab, which is also where every comparable puts it. What
   makes it a screen rather than a form is the second half: the plan is
   worthless without what actually happens beside it, so every category shows
   its budget against its typical month, and the difference is the point.

   THE ARITHMETIC IS THE READER'S. The hero is what is UNPLANNED each month:
   income, less the Budgets, less what the Categories with no Budget typically
   cost (ADR-0039, `unplannedMonthly`). Its three terms are the stat row under it,
   and every row shows the two numbers its verdict came from. The model can
   propose, and it proposes into the same table, row by row, with the
   deterministic baseline still visible beside each suggestion.

   A SUBCATEGORY'S BUDGET IS DRAWN INSIDE ITS PARENT'S, and the indent is the
   claim (khipu-private#77). Budget `Food & drinks` and the cap is on the whole area — its
   children's spending and its own directly-filed Transactions both count
   against it, so the typical month on a parent row is the area's. Budget
   `Coffee` underneath and that is a sub-limit spent WITHIN the parent's, which
   is why the headline adds the parent once and not both: the euros would
   otherwise be in the total twice, and the table's own rows would have added to
   the same wrong figure.

   WHICH LEAVES THE CASE WITH NO RIGHT ANSWER. The sub-limits can sum above the
   parent, and no arithmetic reconciles that: raising the parent states a limit
   nobody set, clamping the children discards ones they did. So both figures
   stay exactly as they were entered and the disagreement is reported at the top
   of the page, naming the parent's cap, the children's total and every child in
   it. The one thing this screen must not do is look settled about it.
--------------------------------------------------------------------------- */



/** What happened to a cell's last write. Absent is the ordinary case: nothing to say. */
type RowState =
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "removed"; previous: number }
  | { kind: "invalid" }
  | { kind: "failed"; text: string };

/** A figure in a cell as it would be typed: "258.40", never the float's "258.4". */
const asTyped = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** The sticky bar's sentence, which a staged cell points at for its description. */
const PROPOSED_NOTE = "budget-proposed-note";

/** How long "Saved" stays under a cell; long enough to be read after tabbing on. */
const SAVED_FOR_MS = 4_000;

const without = <T,>(o: Record<string, T>, id: string): Record<string, T> => {
  if (!(id in o)) return o;
  const next = { ...o };
  delete next[id];
  return next;
};

export function Budget({
  summary, categories, stats, aiConnected, pressure, prefill = [],
}: {
  summary: BudgetSummary;
  categories: CategoryRow[];
  stats: CategoryStats[];
  aiConnected: boolean;
  /** Budgets their own signed commitments already fill. See lib/planning. */
  pressure: BudgetPressure[];
  /** Each Category's 12-month average, or why there is none. Offered, never written. */
  prefill?: BudgetPrefillRow[];
}) {
  const cur = summary.currency;
  /* THE HERO AND THE WARNING READ THIS ONE VALUE, the server's `projectedSurplus`, which is
     `unplannedMonthly` of the three terms on screen (`getBudgetSummary`). The view used to
     compute it again from those terms, which made two computations of one figure and a test
     whose fixture had to hold the stored field deliberately stale. "Left to allocate"
     (income − budgeted) sat over a callout that said the plan was short once the
     unbudgeted Categories were counted: two figures for one question. */
  const unplanned = summary.projectedSurplus;
  const symbol = currencySymbol(cur);
  /** The prefill's Save and Skip only. A cell's own write is tracked per row, in `rowState`. */
  const [saving, start] = useTransition();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rowState, setRowState] = useState<Record<string, RowState>>({});
  /** The latest outcome, for the one live region: per-row text is not announced. */
  const [said, setSaid] = useState("");
  const [prefillFailed, setPrefillFailed] = useState<string | null>(null);
  const refresh = useRefresh();

  const [page, setPage] = useState(0);

  /* THE PREFILL IS A PROPOSAL HELD HERE AND NOTHING ELSE. Pressing the button
     copies the 12-month averages into this map for Categories with no Budget;
     nothing is written until "Save", and "Discard" empties it, so a reader who
     never presses either has written no Budgets (khipu-private#422). */
  const [proposal, setProposal] = useState<Record<string, number>>({});
  const offered = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of prefill) {
      const c = categories.find((x) => x.id === p.categoryId);
      if ("monthly" in p && p.monthly > 0 && c && isSpend(c.bucket) && !(c.budget && c.budget > 0)) {
        out[p.categoryId] = p.monthly;
      }
    }
    return out;
  }, [prefill, categories]);
  const proposed = Object.keys(proposal).length;
  const withheldWhy = useMemo(
    () => new Map(prefill.flatMap((p) => ("withheld" in p ? [[p.categoryId, p.withheld] as const] : []))),
    [prefill],
  );
  /* ---------------------------------------------------------------------
     WHAT THE PLAN WOULD BE IF THE STAGED AVERAGES WERE SAVED.

     THE BUTTON SAID THE READER SHOULD WATCH THE FIGURE MOVE, AND IT DID NOT.
     Staging the averages changed only the planned bar; the hero and the two
     tiles beside it kept the saved plan, so a reader deciding whether to press
     Save could not see what Save would do to the one number the page leads with.

     THE HERO KEEPS THE SAVED FIGURE. It is the plan as it stands, and a
     headline that changed before anything was written would report a plan
     nobody has made. The "if saved" figure goes in the line under it and in the
     tiles' notes, in words that say so.

     THE SAME ARITHMETIC AS THE SERVER'S, not a second copy of it:
     `plannedTotal`, `unbudgetedTypical` and `unplannedMonthly` are the three
     functions `budgetSummary` computes the saved figures with, here applied to
     the saved Budgets plus the staged ones. With nothing staged they give back
     exactly the server's numbers, which `budget-limits.test.ts` asserts.
  --------------------------------------------------------------------- */
  const staged = useMemo(() => categories.map((c) => ({
    id: c.id, parentId: c.parentId, budget: isCapped(c) ? c.budget : proposal[c.id] ?? null,
  })), [categories, proposal]);
  const ifSaved = proposed === 0 ? null : (() => {
    const totalBudgeted = plannedTotal(staged);
    const uncapped = unbudgetedTypical(staged, stats);
    return {
      totalBudgeted,
      unbudgetedTypical: uncapped,
      unplanned: unplannedMonthly({ expectedIncome: summary.expectedIncome, totalBudgeted, unbudgetedTypical: uncapped }),
    };
  })();
  const planned = ifSaved?.totalBudgeted ?? summary.totalBudgeted;

  /* THE ORDER IS FIXED FOR THE VISIT. Rows sort budgeted-first, so once a save
     refreshes the page a row the reader has just budgeted jumped up the table and
     one just cleared fell down it, possibly onto the next page, taking its
     "Budget removed" and its Undo with it while focus had already moved on. The
     first render's order is kept until the next load, which sorts afresh. */
  const [rank] = useState(() => new Map(sortRows(categories, stats).map((r, i) => [r.id, i])));
  const rows = useMemo(() => sortRows(categories, stats, rank), [categories, stats, rank]);

  /* ---------------------------------------------------------------------
     PAGED, BECAUSE THE TABLE HAD NO BOUND AND THE OWNER KEPT ADDING CATEGORIES.

     Measured at 1440×900 against the real database: 3.78 screens, one 47-row
     table of 2,287px, against a 3.5-screen ceiling. It crossed the line on four
     new categories, which is the tell — the length of this surface was a fact
     about somebody's data rather than a decision anybody made.

     THE SORT ABOVE IS WHY THIS COSTS ALMOST NOTHING HERE. Rows are already
     ordered "budgeted first, then by what they actually cost", so page one is
     the categories a reader came to look at and page two is the tail they were
     scrolling past. A category with no budget and no spending is not something
     to scroll past, as the comment on `first` puts it — and now it is not
     something to scroll past on arrival either.

     IN TOP-LEVEL CATEGORIES, through the same helper `CategoriesTable` uses. A
     child paged away from the parent whose budget rolls it up would leave the
     indent pointing at nothing — see `pageByTopLevel`.
  --------------------------------------------------------------------- */
  const { shown, pages, at, tops } = pageByTopLevel(rows, page, PARENTS_PER_PAGE);
  const proposedHere = shown.filter((r) => !isCapped(r) && proposal[r.id] != null).length;
  const discardPrefill = () => { setProposal({}); setPrefillFailed(null); };

  const savePrefill = () => start(async () => {
    const r = await acceptBudgets(Object.entries(proposal).map(([categoryId, monthly]) => ({ categoryId, monthly })));
    setPrefillFailed(r.ok ? null : r.message);
    setSaid(r.message);
    if (r.ok) startTransition(() => { setProposal({}); refresh(); });
  });

  /* ---------------------------------------------------------------------
     A WRITE THE READER CAN SEE, row by row.

     THE ANSWER WAS THROWN AWAY. `saveBudget` returns `{ ok, message }` and the
     cell awaited it and ignored it, so a refused save (an expired session, a
     Category deleted in another tab) looked exactly like a saved one, and a
     figure the parser could not read was dropped while its text stayed in the
     box. Each row now carries its own state, printed under its input and spoken
     through the one live region below the table.

     AND THE PAGE DID NOT MOVE. The action revalidates other routes and the view
     never re-read its own props, so after a save the hero and the three tiles
     kept the figures from before it: the plan the reader had just changed,
     reported as it no longer was (the trap `lib/use-refresh.ts` records). The
     draft is cleared in the SAME transition as the refresh, so the cell keeps the
     typed figure until the server's copy of it arrives, rather than flashing back.

     ONLY THE ROW BEING SAVED IS DISABLED. The whole table was, through one shared
     transition, so tabbing on from a cell landed focus in an input that was
     disabled a moment later and dropped it.
  --------------------------------------------------------------------- */
  const write = async (r: Row, monthly: number | null, undoTo: number | null) => {
    setRowState((s) => ({ ...s, [r.id]: { kind: "saving" } }));
    let res: { ok: boolean; message: string };
    try {
      res = await saveBudget(r.id, monthly);
    } catch {
      res = { ok: false, message: "Not saved: the server did not answer. Try again." };
    }
    startTransition(() => {
      if (!res.ok) {
        setRowState((s) => ({ ...s, [r.id]: { kind: "failed", text: res.message } }));
        setSaid(`${r.name}: ${res.message}`);
        return;
      }
      setDraft((d) => without(d, r.id));
      /* A ROW SAVED BY HAND LEAVES THE PROPOSAL, or "Save N budgets" would later
         overwrite the figure just typed with the staged average. */
      setProposal((p) => without(p, r.id));
      setRowState((s) => ({
        ...s,
        [r.id]: monthly === null && undoTo != null ? { kind: "removed", previous: undoTo } : { kind: "saved" },
      }));
      setSaid(monthly === null ? `Budget for ${r.name} removed.` : `Budget for ${r.name} saved.`);
      refresh();
    });
  };

  const commit = (r: Row) => {
    const edit = budgetEdit(draft[r.id], r.budget);
    switch (edit.kind) {
      case "unchanged":
        // Typed back to what was saved: drop the draft so the cell is the saved figure again.
        if (r.id in draft) setDraft((d) => without(d, r.id));
        return;
      case "invalid":
        setRowState((s) => ({ ...s, [r.id]: { kind: "invalid" } }));
        setSaid(`${r.name}: not an amount. Type a figure such as 250, or clear the box to remove the budget.`);
        return;
      case "remove":
        void write(r, null, r.budget);
        return;
      case "save":
        void write(r, edit.monthly, null);
    }
  };

  /** Put the saved figure back: Escape, or the Revert beside a refusal. */
  const revert = (id: string) => {
    setDraft((d) => without(d, id));
    setRowState((s) => without(s, id));
  };

  /* "SAVED" IS A CONFIRMATION, NOT A STATE, so it goes after a few seconds; a
     refusal and an undo stay until the reader acts on them. The timer is armed
     here and never inside an updater, which StrictMode runs twice
     (`react-hazards.test.ts`). */
  useEffect(() => {
    const done = Object.keys(rowState).filter((id) => rowState[id].kind === "saved");
    if (done.length === 0) return;
    const t = setTimeout(() => setRowState((s) => {
      const next = { ...s };
      for (const id of done) if (next[id]?.kind === "saved") delete next[id];
      return next;
    }), SAVED_FOR_MS);
    return () => clearTimeout(t);
  }, [rowState]);

  return (
    <Page
      /* THE ARITHMETIC, and the three numbers it came from. It used to be two
         components deep, inside `settings/BudgetPlan`, which is why this was
         the only screen whose headline could not be found by reading its view.
         See components/budget/ProposeBudgets for what stayed behind. */
      hero={
        <Hero
          label="Unplanned each month"
          /* AND IT NEEDS AN INCOME TO BE A SUBTRACTION AT ALL. With no take-home
             pay on file `expectedIncome` is 0, so the headline read "€0 unplanned"
             before any budget was set and a negative figure after, both derived
             from a number the app has never been told. The callout below said so
             and was not enough: a reader reads the 46px number. Same refusal as
             the Goals total and the Equity hero, for the same reason. */
          {...(summary.incomeSource === "none"
            ? {
              withheld: "no take-home pay on file, so there is nothing to subtract "
                + "budgets from — set it in Settings, under Your situation",
            }
            : {
              value: <Money n={unplanned} currency={cur} />,
              /* While averages are staged the line under the figure is what Save
                 would make it, and says so; the formula comes back after. */
              note: ifSaved
                ? <>Once the {proposed} proposed {proposed === 1 ? "budget is" : "budgets are"} saved:{" "}
                  <span className="tnum font-medium text-foreground"><Money n={ifSaved.unplanned} currency={cur} /></span></>
                : "income, less budgets, less typical spend with no budget",
            })}
        >
          {/* BESIDE THE FIGURE, because the button changes the figure's second
              term and the reader should watch it do so, in the note under it.
              Offered, never applied: see `proposal`. Save and Discard are at the
              foot of the table, beside the cells they write. */}
          {Object.keys(offered).length > 0 && proposed === 0 && (
            <Button size="sm" variant="secondary" disabled={saving} className="max-sm:h-10"
              onClick={() => setProposal(offered)}>
              Start from 12-month averages
            </Button>
          )}
        </Hero>
      }
      /* THE THREE TERMS OF THE FIGURE, in the order they are subtracted. Withheld,
         not zero, when there is no income to start from. The budget count and its
         sub-limits moved here from the hero's note: the table below shows more
         budgets than the count, because a sub-limit is spent inside its parent's
         cap rather than beside it, so the difference stays on the same line as
         the count. */
      stats={<>
        {summary.incomeSource === "none"
          ? <Stat label="Expected income" withheld="no take-home pay on file" />
          : (
            <Stat
              label="Expected income"
              value={<Money n={summary.expectedIncome} currency={cur} />}
              note={summary.incomeSource === "profile" ? "your take-home pay" : "inferred from your accounts"}
            />
          )}
        <Stat
          label="Budgeted"
          value={<Money n={summary.totalBudgeted} currency={cur} />}
          note={ifSaved
            ? <><Money n={ifSaved.totalBudgeted} currency={cur} /> once the proposed are saved</>
            : <>
              across {summary.budgetedCount} {summary.budgetedCount === 1 ? "category" : "categories"}
              {summary.subLimits > 0 && <>
                {", holding "}{summary.subLimits}{" "}
                {summary.subLimits === 1 ? "sub-limit" : "sub-limits"}
              </>}
            </>}
        />
        <Stat
          label="No budget, typical"
          value={<Money n={summary.unbudgetedTypical} currency={cur} />}
          note={ifSaved
            ? <><Money n={ifSaved.unbudgetedTypical} currency={cur} /> once the proposed are saved</>
            : `${summary.unbudgeted.length} ${summary.unbudgeted.length === 1 ? "category" : "categories"}`}
        />
      </>}
      /* ---------------------------------------------------------------------
          EVERY CAVEAT IS ONE LINE, AND EVERY FIGURE IS STILL IN IT.

          THE COMPLAINT WAS COUNTED, NOT FELT: "look at the amount of things
          before I even see the budget." Three caveats at 33, 25 and 20 words
          filled the first screen with prose, and the table the route is named
          for started below the fold. Making them QUIETER — which is what the
          previous pass did — left three paragraphs that were merely softer.

          SO THE CLAIM IS THE TITLE AND THE REASONING FOLDS, which is the
          truncated pyramid `Callout`'s own header argues for and docs/concepts/design.md
          quotes NN/g on. 78 words become 24, and the fold costs nothing that
          was load-bearing: what a reader has to see is WHICH numbers disagree
          and by how much, and that is exactly what a title can carry.

          THE OBJECTION THIS REPLACES IS WORTH KEEPING VISIBLE. The
          contradictions callout used to say, in a comment: "AND NO `title`,
          DELIBERATELY … a headline of 'these budgets disagree' would be the
          whole of what a reader is guaranteed to see, and naming the figures is
          precisely the criterion." That was right about the criterion and wrong
          that a title cannot meet it — `BudgetOverrun` carries `parentName`,
          `parentBudget`, `childrenTotal` and `over` as fields, so the title is
          composed from the figures rather than being a headline about them.
          Nothing is behind the fold except the sentence explaining what to do.
      --------------------------------------------------------------------- */
      notices={<>
        {/* SUB-LIMITS THAT DO NOT FIT INSIDE THE CAP ABOVE THEM, reported and
            not reconciled. Both figures are exactly as they were typed: the
            arithmetic that would make them agree has to invent a limit nobody
            set or discard one somebody did, and either would put a number on
            this page that the reader never chose. So the page says which
            numbers disagree and by how much, and leaves the decision where it
            belongs. Same refusal as a manual valuation against a computed one.

            ONE CALLOUT PER CONTRADICTION rather than one holding N paragraphs,
            because the figures belong to a parent: two of them under a single
            heading would need a title that named neither. */}
        {summary.contradictions.map((c) => (
          /* NO `title`, AND THE FOLD IS WHY. A titled `Callout` keeps its body out
             of the server markup entirely, and `budget.test.tsx` requires these
             figures to be "in the markup rather than behind a disclosure" —
             deliberately, because the reader has to know WHICH of their own
             numbers to change and the child names live in the sentence. Tried the
             other way round first: a title carrying the parent's two figures, with
             the children folded. Four tests said no, and they were right. */
          <Callout key={c.parentId} variant="warn"><WithAmounts text={c.flag} /></Callout>
        ))}

        {summary.incomeSource === "none" && (
          <Callout variant="warn">
            No take-home pay on file, so there is nothing to budget against. Set it under{" "}
            <Link href="/settings/situation" className="underline underline-offset-2">Your situation</Link>{" "}
            in Settings.
          </Callout>
        )}

        {summary.incomeSource === "observed" && summary.observedIncome > 0 && (
          <Callout title="Income is inferred from what landed in your accounts, not from a figure you set">
            Measured over the last {summary.incomeMonths} complete months. A bonus, a refund or a
            quiet month all move it — entering your take-home pay under{" "}
            <Link href="/settings/situation" className="underline underline-offset-2">Your situation</Link> makes
            every figure here firmer.
          </Callout>
        )}

        {summary.incomeSource === "profile" && summary.observedIncome > 0 &&
          Math.abs(summary.observedIncome - summary.expectedIncome) / summary.expectedIncome > 0.15 && (
          /* ONE SENTENCE, EVERY FIGURE, NO FOLD. It was 25 words over two lines
             and the only part that was not a figure or the claim was "worth
             checking which is right BEFORE BUDGETING AGAINST IT" — a instruction
             the reader is already carrying out by being on this page. */
          <Callout variant="warn">
            Take-home is set to <Money n={summary.expectedIncome} currency={cur} />, but{" "}
            <Money n={summary.observedIncome} currency={cur} /> a month landed over{" "}
            {summary.incomeMonths} months — worth checking which is right.
          </Callout>
        )}

        {/* WHAT THE HERO'S THIRD TERM IS MADE OF. The headline already subtracts
            these Categories' typical cost (ADR-0039), so this says which they are
            and reads the SAME `unplanned` the hero does: it used to be the one
            place the unbudgeted spend was counted, which is how a hero and the
            warning beneath it came to disagree. */}
        {summary.unbudgeted.length > 0 && (
          <Callout variant={unplanned < 0 ? "danger" : "info"}>
            {summary.unbudgeted.length}{" "}
            {summary.unbudgeted.length === 1 ? "category has" : "categories have"} no budget and typically cost{" "}
            <span className="tnum"><Money n={summary.unbudgetedTypical} currency={cur} /></span> a month;
            counting them,{" "}
            {unplanned < 0
              ? <>the plan is <Money n={Math.abs(unplanned)} currency={cur} /> short each month.</>
              : <><Money n={unplanned} currency={cur} /> a month is still unplanned, {" "}
                  {summary.projectedSavingsRate}% of income, against a{" "}
                  {summary.targetSavingsRate}% target.</>}
          </Callout>
        )}
      </>}
      assist={<ProposeBudgets summary={summary} aiConnected={aiConnected} />}
    >
      <Section
        title="Category by category"
        /* ---------------------------------------------------------------
           NO DESCRIPTION, WHICH IS THE ONE THING WISE NEVER HAS. Its
           "Transactions" heading carries no paragraph: the list explains
           itself, and a sentence above it would be read once and skipped
           for ever after.

           WHAT THE 41 WORDS SAID, and where each part went. "What you
           planned, against what a typical month actually costs" is the
           column headers, immediately below, said twice. "Subcategories are
           indented, and a budget on the row above caps the whole area" is
           what the indent and the sub-limit label say — and what the
           contradiction callout says with real figures when it matters.
           "Leave a budget empty and the category still spends — it is just
           not held to anything" is the only part that was not visible
           elsewhere, and it is now the caveat directly above, which states
           it in figures: a handful of categories, no budget, a fixed sum a month.

           So the paragraph was three restatements and one thing said better
           somewhere else. A heading and the table is the whole reading.
        --------------------------------------------------------------- */
      >
        <div className="mb-3 flex flex-col gap-2.5">
          <PlannedBar
            planned={planned}
            income={summary.incomeSource === "none" ? null : summary.expectedIncome}
            source={summary.incomeSource === "profile" ? "profile" : "observed"}
            currency={cur}
          />
        </div>
        {rows.length === 0 ? (
          <Empty>No categories yet. They appear as transactions are categorised.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              {/* ONE HAIRLINE UNDER THE HEAD AND NONE PER CELL. There were four
                  border segments on every one of 25 rows — a hundred drawn lines,
                  which once the card outlines went became the most prominent thing
                  on the page. Rows are separated by their own padding now, and the
                  only rules left are this one and the divider that opens each
                  top-level group below. */}
              <thead>
                <tr className="border-b border-border text-[11.5px] font-medium text-muted-foreground">
                  <th className="px-2.5 pb-2 text-left font-medium">Category</th>
                  {/* Two of the four columns are a line under the name on a phone:
                      see the category cell. */}
                  <th className="hidden px-2.5 pb-2 text-right font-medium sm:table-cell">Typical month</th>
                  <th className="px-2.5 pb-2 text-right font-medium">Budget</th>
                  <th className="hidden px-2.5 pb-2 text-right font-medium sm:table-cell">Against plan</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => {
                  const value = draft[r.id]
                    ?? (r.budget == null ? (proposal[r.id] != null ? asTyped(proposal[r.id]) : "") : asTyped(r.budget));
                  const has = r.budget != null && r.budget > 0;
                  const state = rowState[r.id];
                  /* A STAGED AVERAGE LOOKS STAGED. It used to look exactly like a
                     saved Budget, told apart only by a hover title, so a reader
                     could not see which figures Save would write. */
                  const isProposed = !isCapped(r) && proposal[r.id] != null && !(r.id in draft);
                  // Positive means the plan is tighter than reality.
                  const gap = has ? r.typical - r.budget! : null;
                  /* A RULE OPENS EACH FAMILY, which is the one place a line earns
                     itself: it groups, where a line under every row only separated.
                     Not on the first row — a rule directly under the header would
                     read as a second header. */
                  const opensGroup = r.depth === 0 && i > 0;
                  const cell = cn("px-2.5 py-2", opensGroup && "border-t border-border");
                  /* ONCE, BECAUSE IT IS DRAWN TWICE: in its own column from `sm`
                     up, and on the line under the name below it. */
                  const typical = r.months >= 3
                    ? /* A PARENT'S TYPICAL MONTH IS THE WHOLE AREA'S, which
                         is the figure its budget is judged against and is
                         not the sum of the rows beneath it — its own
                         directly-filed spending is in there too. */
                      <span title={r.hasChildren
                        ? `Everything filed under ${r.name}, and on ${r.name} itself`
                        : undefined}>
                        <Money n={r.typical} currency={cur} />
                      </span>
                    : /* Under three months a trimmed mean says nothing,
                         and printing one anyway is how a budget gets
                         set from a single unusual month.

                         THE REASON IS PRINTED, NOT HOVERED. It was a dash
                         with the count in a `title`, out of reach of touch
                         and keyboard, beside two more dashes on the same row
                         that meant other things. A figure that is not there
                         says why ("A figure that is not there says why"). */
                      <span className="text-[12px]">
                        {r.months === 0 ? "no spending yet" : `${r.months} month${r.months === 1 ? "" : "s"} so far`}
                      </span>;
                  const quiet = r.months < 3 || gap == null || Math.abs(gap) < 0.5;
                  const verdictTone = quiet || gap == null ? "text-muted-foreground"
                    : gap > 0 ? "text-[var(--neg-text)]" : "text-[var(--pos)]";
                  const verdict = r.months < 3
                    ? "needs 3 months"
                    : gap == null || Math.abs(gap) < 0.5
                      ? "on plan"
                      : <><Money n={Math.abs(gap)} currency={cur} /> {gap > 0 ? "over" : "under"}</>;
                  return (
                    <tr key={r.id}>
                      <td className={cell}>
                        {/* THE INDENT IS THE CLAIM, so it is padding on the cell
                            rather than a space in the label: a subcategory sits
                            under the row whose budget contains it. The bucket
                            chip is dropped on an indented row because a
                            subcategory carries a COPY of its parent's bucket and
                            repeating it beneath the parent's own says nothing. */}
                        {/* THE NAME WRAPS AND THE LABEL FOLLOWS IT, rather than a
                            flex row that truncates: a phone leaves this column
                            about 170px, and "Pension (Riester)" beside "sub-limit"
                            does not fit in that. Text wraps under itself, not
                            under the swatch. */}
                        <span
                          className="flex items-start gap-2"
                          style={r.depth ? { paddingLeft: "1.25rem" } : undefined}
                        >
                          <span
                            aria-hidden className="mt-[0.3em] size-2 shrink-0 rounded-[2px]"
                            style={{ background: bucketColor(r.bucket) }}
                          />
                          <span className="min-w-0">
                          <span className={cn(r.depth === 0 && "font-medium")}>
                            {r.name}
                          </span>
                          {/* THE BUCKET NAME STAYS ON A TOP-LEVEL ROW AND CANNOT GO,
                              which is the accessibility half of the dot beside it:
                              drop the word and the bucket is conveyed by colour
                              alone, and docs/concepts/design.md refuses that in the same breath
                              as it says colour is for direction and status.

                              THE CHILD LABEL WENT, AND IT WAS FIFTEEN OF IT. Every
                              indented row read "sub-limit" in grey — the single most
                              repeated string on the page, saying what the indent
                              already says. What the word actually carries is that
                              this row's budget is a cap spent inside its parent's,
                              which only has consequences when the row HAS a budget.
                              So it is labelled there, on about three rows, and
                              nowhere else. */}
                          {r.depth === 0 ? (
                            <span className="ml-2 text-[11px] whitespace-nowrap text-muted-foreground">
                              {bucketLabel(r.bucket)}
                            </span>
                          ) : has && r.cappedFromAbove ? (
                            <span className="ml-2 text-[11px] whitespace-nowrap text-muted-foreground">sub-limit</span>
                          ) : null}
                          {/* ---------------------------------------------------
                              THE OTHER TWO COLUMNS, ON A PHONE.

                              Four columns at 390px made a 498px table in a 302px
                              scroller, and what was cut off was the Budget input,
                              the one cell on the page that can be changed. Two
                              columns fit, so the read-only figures move under the
                              name, in the same words. The bar does not come: the
                              figure beside it already says by how much.

                              Under three months the count stands alone, because
                              "2 months so far · needs 3 months" says one thing
                              twice.
                          --------------------------------------------------- */}
                          <span className="mt-0.5 block text-[12px] tnum text-muted-foreground sm:hidden">
                            {/* Each half kept whole, so a narrow row breaks at the dot
                                and never between a figure and its "over". */}
                            <span className="whitespace-nowrap">{r.months >= 3 ? <>{typical} typical</> : typical}</span>
                            {has && r.months >= 3 && <> · <span className={cn("whitespace-nowrap", verdictTone)}>{verdict}</span></>}
                          </span>
                          </span>
                        </span>
                      </td>
                      <td className={cn(cell, "hidden text-right tnum text-muted-foreground sm:table-cell")}>
                        {typical}
                      </td>
                      <td className={cn(cell, "text-right")}>
                        {/* AN INPUT AT REST, NOT A GHOST (#108). This was transparent
                            until hover — twenty-five of them so the table did not
                            draw a column of capsules — and the cost was that
                            nothing said a figure could be typed over: the editable
                            column read as a report. `NumberInput` carries the
                            shared input border and the symbol is the DATA'S
                            currency, so the box says what it saves in.

                            THE PLACEHOLDER DASH STAYS. An empty input is
                            indistinguishable from a cell with nothing in it, and
                            "no budget" is a state this page reports rather than an
                            absence of one — the same argument `Stat` makes about a
                            withheld figure needing a mark. */}
                        <NumberInput
                          value={value} disabled={state?.kind === "saving"} prefix={symbol}
                          aria-invalid={state?.kind === "invalid" || state?.kind === "failed" || undefined}
                          aria-describedby={state ? `budget-state-${r.id}` : isProposed ? PROPOSED_NOTE : undefined}
                          /* NAMED WITH ITS PARENT, because the same subcategory
                             name under two parents is legal and "Monthly budget
                             for Coffee" would then be two identical controls to
                             anybody reading the page through a screen reader. */
                          aria-label={r.parentName
                            ? `Monthly budget for ${r.name}, within ${r.parentName}`
                            : `Monthly budget for ${r.name}`}
                          placeholder="—"
                          title={isProposed ? "12-month average, not saved yet" : withheldWhy.get(r.id)}
                          /* The placeholder dash IS the "no budget" state (above), so it
                             is held to text contrast: the browser's default grey was 3.3:1. */
                          /* 40px TALL AND 16px ON A PHONE. The 29px box was a
                             thumb target under the 40px floor, and iOS zooms the
                             whole page into any field set under 16px, then leaves
                             it zoomed. */
                          className={cn("h-10 w-28 py-1 text-[16px] placeholder:text-muted-foreground sm:h-auto sm:text-[12.5px]",
                            isProposed && "border-dashed border-foreground/50")}
                          onValueChange={(v) => setDraft((d) => ({ ...d, [r.id]: v }))}
                          onBlur={() => commit(r)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                            if (e.key === "Escape") revert(r.id);
                          }}
                        />
                        {state && <CellState id={`budget-state-${r.id}`} state={state}
                          onUndo={state.kind === "removed" ? () => void write(r, state.previous, null) : undefined}
                          onRevert={state.kind === "invalid" || state.kind === "failed" ? () => revert(r.id) : undefined}
                        />}
                      </td>
                      {/* THE PROPORTION IS DRAWN AND THE DIFFERENCE IS STILL A
                          NUMBER, which is the trade this column exists to make.

                          It read "−€197" over "72% of plan" — two numbers of the
                          same fact, the second in 10.5px grey, on all 25 rows. A
                          reader scanning for "which of these is in trouble" was
                          comparing percentages in small text down a column, which
                          is the job a bar does in one glance and prose does badly.

                          SO THE BAR REPLACES THE PERCENTAGE AND NOT THE FIGURE.
                          The difference is exact and the bar is approximate; an
                          exact figure is what somebody acts on and this page's
                          whole argument is that a plan has to be checkable. The
                          bar is capped at 100% — over-plan is a full bar in the
                          negative tone — and the figure beside it says by how
                          much, so nothing is lost to the cap. */}
                      <td className={cn(cell, "hidden px-2.5 text-right sm:table-cell")}>
                        {/* ---------------------------------------------------
                            A VERDICT ONLY WHERE THERE IS A FIGURE, AND IN WORDS.

                            THE DASH WAS RED. Under three months the cell printed
                            "—" but took its colour from the gap it refused to
                            show, so a withheld comparison still delivered its
                            verdict. It now says what it needs, in the muted tone.

                            "+€126" IN RED MEANT OVER. The sign came from a
                            subtraction the page never stated (typical − budget),
                            a screen reader heard only "plus", and the AI
                            proposal printed the opposite convention. "over" and
                            "under" say it; the tone repeats it for the eye.

                            NO BUDGET, NO VERDICT, AND NO MARK. The Budget cell
                            beside it already says "no budget" with its dash, so a
                            third dash on the row restated it.

                            THE RED IS `--neg-text`, not `--neg`: the chart red is
                            3.9:1 as 12.5px text on the light card, under AA, and
                            this figure is text (globals.css).
                        ---------------------------------------------------- */}
                        {has && <div className={cn("tnum", verdictTone)}>{verdict}</div>}
                        {gap != null && r.months >= 3 && r.budget! > 0 && (
                          <div
                            /* THE TRACK IS `bg-border` AND NOT `bg-surface-2`, which
                               was the first attempt and read as an underline rather
                               than a bar: in the light theme those two tokens are a
                               hair apart, so only the fill was visible and the
                               proportion — the whole point of drawing it — could not
                               be seen. A bar with no visible track is a coloured
                               rule.

                               THE TOKENS ARE NAMED AND THEIR VALUES ARE NOT, because
                               `react-hazards.test.ts` greps every component for a
                               colour literal and does not care that this one was in
                               a comment explaining a colour decision. It is right
                               not to: the values are in `globals.css` and a second
                               copy in prose goes stale the first time either is
                               re-stepped. */
                            className="mt-1 ml-auto h-1.5 w-16 overflow-hidden rounded-full bg-border"
                            /* THE NUMBER IS THE ACCESSIBLE ANSWER, so the bar is
                               decoration that repeats it. A `progressbar` role here
                               would make a screen reader read the same fact twice,
                               once as a percentage nobody can act on. */
                            aria-hidden
                          >
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, (r.typical / r.budget!) * 100)}%`,
                                background: gap > 0 ? TONE_VAR.neg : TONE_VAR.pos,
                              }}
                            />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {/* ONLY WHERE THERE IS MORE THAN ONE PAGE, and the accessible names
                match `DataTable`'s and `CategoriesTable`'s. Three pagers answering
                to three different labels is the drift the design system exists to
                stop, and the browser suite navigates by these. */}
            {pages > 1 && (
              /* 40px buttons on a phone; the 20px ones were a thumb's width short. */
              <div className="flex flex-wrap items-center gap-3 pt-3 text-[11.5px] text-muted-foreground">
                <button
                  type="button" aria-label="Previous page" disabled={at === 0}
                  onClick={() => setPage(at - 1)}
                  className="rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-40 max-sm:min-h-10 max-sm:px-4"
                >
                  Previous
                </button>
                <button
                  type="button" aria-label="Next page" disabled={at >= pages - 1}
                  onClick={() => setPage(at + 1)}
                  className="rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-40 max-sm:min-h-10 max-sm:px-4"
                >
                  Next
                </button>
                {/* IN THE UNIT IT PAGES IN. "1–10 of 31" beside a table drawing
                    thirteen rows would be a figure contradicting its own screen,
                    which is the one thing a count may never do here. */}
                <span className="tnum">
                  {at * PARENTS_PER_PAGE + 1}–{Math.min((at + 1) * PARENTS_PER_PAGE, tops)}
                  {" "}of {tops} top-level categories
                </span>
              </div>
            )}
          </div>
        )}
        {/* ---------------------------------------------------------------
            SAVE AND DISCARD SIT UNDER THE CELLS THEY WRITE, and stay in view.

            They were in the hero, about 650px above the table at 1440×900,
            so a reader checking the staged figures scrolled away from the
            button that would save them, and "Save 13 budgets" counted rows on
            the next page that nobody could see. The bar is sticky to the foot of
            the viewport (above the phone's bottom bar) while the table is on
            screen, and says how many of the staged rows this page shows.

            IT NAMES BOTH AVERAGES, because they differ and a reader will see
            them differ: the staged figure is a plain mean of the last twelve
            complete months (`budgetPrefill`), and the Typical month column is a
            trimmed mean (`categoryStats`), so an accepted average can still
            show a small figure against plan.
        --------------------------------------------------------------- */}
        {/* ---------------------------------------------------------------
            ON A PHONE THE BAR IS FIXED, NOT STICKY, AND SHORTER.

            Sticky only holds while its table is on screen, and on a 390px phone
            the table began about a screen and a half below the button that
            stages the averages: pressed, the hero's note changed and there was
            no Save anywhere in view. Fixed above the bottom bar it is in reach
            of a thumb the moment there is something to save, and the hero stays
            visible above it doing the arithmetic.

            So it carries the claim and the buttons only. The two qualifiers,
            how many are on this page and why the averages differ, are printed
            in the flow under the table instead, where there is room for them;
            the spacer keeps the last rows from sitting under the bar.
        --------------------------------------------------------------- */}
        {proposed > 0 && (<>
          <p className="mt-3 text-[12px] leading-relaxed text-muted-foreground sm:hidden">
            {proposedHere < proposed && <>{proposedHere === 0 ? "None" : proposedHere} of the {proposed} on this page. </>}
            Each is a plain 12-month average; Typical month trims unusual months, so the two can differ.
          </p>
          <div aria-hidden className="h-32 sm:hidden" />
          <div
            data-prefill-bar
            className={cn(
              "z-10 mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border bg-card py-3",
              "max-sm:fixed max-sm:inset-x-0 max-sm:bottom-[var(--bottom-bar-clear)] max-sm:mt-0 max-sm:px-4",
              "max-sm:shadow-[0_-6px_16px_-8px_rgb(0_0_0/0.25)] sm:sticky sm:bottom-0",
            )}
          >
            <p id={PROPOSED_NOTE} className="min-w-0 flex-1 basis-80 text-[12.5px] leading-relaxed">
              <span className="font-medium">
                {proposed} proposed {proposed === 1 ? "budget" : "budgets"}
              </span>{" "}
              in dashed boxes<span className="max-sm:hidden">, each its category&rsquo;s plain 12-month average</span>, not saved yet
              <span className="max-sm:hidden">
                {proposedHere < proposed && <>; {proposedHere === 0 ? "none" : proposedHere} on this page</>}.
                {" "}<span className="text-muted-foreground">
                  Typical month trims unusual months, so the two can differ.
                </span>
              </span>
            </p>
            <div className="flex items-center gap-2 max-sm:w-full">
              <Button size="sm" disabled={saving} onClick={savePrefill} className="max-sm:h-10 max-sm:flex-1">
                Save {proposed} {proposed === 1 ? "budget" : "budgets"}
              </Button>
              <Button size="sm" variant="ghost" disabled={saving} onClick={discardPrefill} className="max-sm:h-10">
                Discard
              </Button>
            </div>
            {/* A REFUSED SAVE KEEPS THE PROPOSAL AND SAYS WHY, beside the button
                that failed. */}
            {prefillFailed && (
              <p className="flex w-full items-center gap-1.5 text-[12px]">
                <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-destructive" />
                {prefillFailed}
              </p>
            )}
          </div>
        </>)}
        {/* ONE LIVE REGION FOR THE TABLE, present from the first render, because a
            region that appears together with its text is not announced. Each row's
            own line is for the eye; this is the same outcome, spoken once. */}
        <p aria-live="polite" className="sr-only">{said}</p>
      </Section>

      {/* ---------------------------------------------------------------------
          THE TABLE COMES FIRST, AND THAT IS THE WHOLE OF THIS CHANGE.

          "Look at the amount of things before I even see the budget." Four blocks
          sat between the reader and the table on a route called Budget: the hero,
          three caveats, the assist, and this commitments section. The first two
          are fixed by the page contract — a figure leads, and a caveat goes under
          the figure it qualifies — and the assist is one line plus a promise the
          design system requires. This section was the only one whose position was
          nobody's decision, and it was above the table purely because it was
          written after the hero and before the table.

          IT IS A FINDING, NOT THE PURPOSE. What it says is worth saying and is not
          what the reader came for: they came to read and set budgets, and this
          reports that one of them is already spoken for. Below the table it is
          read after the thing it is about, which is also the right order to learn
          it in.

          NOTHING IN THE CONTRACT ORDERS SECTIONS, so this costs nothing to move —
          which is worth stating, because it means the four-blocks-deep table was
          never required by any rule.
      --------------------------------------------------------------------- */}
      {/* A BUDGET SMALLER THAN ITS OWN SIGNED COMMITMENTS CANNOT BE MET.
          This is the one thing a spending report can never tell you: it looks
          backwards, so the best it can say is that last month went over. This
          says no month can come in under — the contracts already signed against
          the budget cost more than it allows — which is knowable now, before the
          money goes. The figures come from lib/planning, which asks every source
          of committed spending the same question; today that is subscriptions,
          tomorrow it could be a loan schedule. */}
      {pressure.length > 0 && (
        <Section
          title="Budgets your commitments already fill"
          icon={AlertTriangle}
          iconTone={pressure.some((p) => p.over > 0) ? "warn" : "default"}
          badges={<Badge variant="outline">{pressure.length}</Badge>}
          description="Recurring charges you have already signed up to, measured against the budget they land in. These are not last month's overspends — they are what every month costs before you decide anything."
        >
          {pressure.map((p) => (
            <div key={p.categoryId} className="rounded-lg bg-surface-2 px-3.5 py-3">
              <div className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
                <span className="font-medium">{p.name}</span>
                <span className={cn("tnum", p.over > 0 && "text-[var(--neg-text)]")}>
                  <Money n={p.committed} currency={cur} /> a month of recurring charges filed here, against a <Money n={p.budget} currency={cur} /> budget
                </span>
                <span className="ml-auto tnum font-medium">
                  {p.over > 0
                    ? <><Money n={p.over} currency={cur} /> over</>
                    : `${Math.round(p.share * 100)}% used`}
                </span>
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                {p.over > 0
                  ? "No month can come in under this budget without cancelling one of them."
                  : "Almost nothing is left in it for anything that is not one of these recurring charges."}
                {" "}
                {p.items.slice(0, 4).map((i, n) => (
                  <Fragment key={`${i.label}-${n}`}>{n > 0 && " · "}{i.label} <Money n={i.monthly} currency={cur} /></Fragment>
                ))}
                {p.items.length > 4 && ` · +${p.items.length - 4} more`}
              </p>
            </div>
          ))}
        </Section>
      )}

    </Page>
  );
}

/* ---------------------------------------------------------------------------
   The line under a Budget cell that says what its last write did.

   NOT COLOUR ALONE, AND NOT THE RED AS TEXT. The words carry the state; a
   refusal adds the warning icon in the negative tone, because that red is 3.9:1
   as small text on the light paper and only an icon may sit under 4.5:1. Undo and
   Revert are real buttons, so a keyboard reaches them straight after the cell.
--------------------------------------------------------------------------- */
function CellState({ id, state, onUndo, onRevert }: {
  id: string;
  state: RowState;
  onUndo?: () => void;
  onRevert?: () => void;
}) {
  /* 40px tall on a phone, by padding the hit area rather than the text. */
  const action = "ml-1.5 rounded underline underline-offset-2 hover:text-foreground "
    + "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-10 max-sm:px-2";
  return (
    /* AS WIDE AS THE BOX ABOVE IT, AND IT WRAPS. "Budget removed. Undo" is wider
       than the 112px input, so the line used to widen the whole column and shift
       every row's figures sideways for four seconds. */
    <p id={id} className="mt-1 ml-auto flex w-28 flex-wrap items-center justify-end gap-x-1 text-right text-[12px] text-muted-foreground">
      {(state.kind === "invalid" || state.kind === "failed") && (
        <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-destructive" />
      )}
      <span className={cn((state.kind === "invalid" || state.kind === "failed") && "text-foreground")}>
        {state.kind === "saving" && "Saving…"}
        {state.kind === "saved" && "Saved"}
        {state.kind === "removed" && "Budget removed."}
        {state.kind === "invalid" && "Not an amount"}
        {state.kind === "failed" && state.text}
      </span>
      {onUndo && <button type="button" className={action} onClick={onUndo}>Undo</button>}
      {onRevert && <button type="button" className={action} onClick={onRevert}>Revert</button>}
    </p>
  );
}
