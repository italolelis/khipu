import { getProfile } from "@/lib/profile";
import { listCategories } from "@/lib/categories";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import type { Scope } from "@/lib/scope";
import { importingConnections } from "@/domain/connections";

/* ---------------------------------------------------------------------------
   What to do first, when there is nothing here yet.

   An empty dashboard used to say "Everything reconciles, the portfolio is
   priced, and no cash is sitting idle" — which is a confident, cheerful lie.
   Nothing reconciled; there was nothing to reconcile. A first-time reader was
   told the app had checked their finances and found them in order.

   NO `onboarding_completed` FLAG. Every step below is derived from the data
   itself, and that is the whole design. A stored flag is a second source of
   truth about a fact the database already knows, and it goes wrong in both
   directions: dismissed once, it hides a step that is genuinely undone; set
   once, it keeps claiming completion after the data behind it is deleted —
   which happened here today, when a database was emptied and every screen
   carried on as though the history were still there.

   Derived state cannot drift. Import transactions and step one completes
   itself. Delete them and it comes back, which is correct: the work really
   does need doing again.

   THE STEPS ARE ORDERED BY DEPENDENCY, not by importance. There is no point
   setting a budget before any spending exists to budget against, and the
   savings rate is meaningless without a stated income. Each step says what it
   UNLOCKS rather than instructing — a checklist that explains why is one
   someone can disagree with, and disagreeing is a legitimate outcome here:
   plenty of people will never set a budget.

   A GUIDE, NOT A SECOND CHECKLIST (khipu-private#421, spec khipu-private#407). The screen presents these
   same steps as a rail with one current step and a reason per step, and three
   steps were added that read the facts the Review tab already writes: whether
   the reader has named an Income stream, whether the model's Rules and the
   uncategorised merchants have been answered, and whether any deposit is still
   unjudged. Nothing here writes. The destinations are the Review tab, the
   Transactions ledger filtered to deposits and the Categories panel, and they
   write through the Operations they always did, so leaving a step half done
   and coming back finds exactly what the data says, because the data is the
   only place it was ever kept.
--------------------------------------------------------------------------- */

export type OnboardingStep = {
  id: string;
  title: string;
  /** What this makes possible. Not an instruction — a reason. */
  why: string;
  done: boolean;
  /** Where the work happens. A settings hash, or a dashboard tab. */
  href?: string;
  tab?: string;
  /** Some steps are a button that does the thing, not a link to go and find it. */
  action?: "sync";
  cta: string;
  /** Progress within the step, when it is a matter of degree. */
  detail?: string;
};

export type Onboarding = {
  steps: OnboardingStep[];
  /** Nothing at all has been imported — the app cannot say anything yet. */
  empty: boolean;
  done: number;
  total: number;
};

export async function onboarding(scope: Scope): Promise<Onboarding> {
  // Onto the port: `Reporting.counts()` already carries both of these for the
  // status bar.
  const counts = await scope.store.reports.counts();
  const transactions = counts.transactions;
  const accounts = counts.accounts;
  /* EVERY ROUTE, once per Source (`importingConnections`): a bank read through the reader's own application is
     a connection too (story 39), and a retired API row is not. */
  const connections = importingConnections(await scope.store.connections.listAll())
    .filter((c) => c.status === "connected").length;

  /* A STATEMENT IS A FILE THE READER EXPORTED THEMSELVES, so the honest count
     is of import runs that had one. `imports` is the audit trail for EVERY
     run, an unattended fetch through a Connection included — same row, no
     `file_name` — and counting all of them would tell someone who has only
     ever pressed Sync that they had imported a Statement. That collapses the
     distinction `GLOSSARY.md` § How data gets in exists to draw, and it is the
     distinction this step is about.
     Onto the port: `ImportWrites.list()`, already scoped to this user. */
  const statements = (await scope.store.imports.list())
    .filter((run) => run.fileName !== null).length;

  /* Uncategorised is measured over ALLOCATIONS, not transactions, so a split
     payment counts once per part and a split parent — whose own category is
     deliberately null — is not counted as unfinished work.
     Onto the port: `Reporting.uncategorisedSpend()`, shared with
     `src/lib/signals.ts` — see `src/domain/reporting.ts` § UncategorisedSpend
     for why one query answers both. */
  const spend = await scope.store.reports.uncategorisedSpend(INVESTMENT_INSTITUTION_LIST);
  const uncategorised = spend.uncategorised;
  const spendRows = spend.spendRows;

  // Onto the port: `Reporting.budgetLines()`, already scoped to this user.
  const budgets = (await scope.store.reports.budgetLines()).length;

  /* THE MODEL'S UNCONFIRMED RULES ARE QUESTIONS, and an author-"model" Rule the
     reader has not acted on is exactly what the Review tab asks about (ADR-0031).
     `confirmed` is the fact; nothing here counts "seen". */
  const pendingModelRules = (await scope.store.rules.list())
    .filter((r) => r.author === "model" && !r.confirmed).length;

  /* AN INCOME STREAM IS A CATEGORY IN THE INCOME BUCKET (GLOSSARY.md § Income
     stream), so naming one is `createCategory` and counting them is a read of
     the same list: no second thing to keep in step. */
  const streams = (await listCategories(scope)).filter((c) => c.bucket === "income").length;

  /* DEPOSITS NOBODY HAS ANSWERED FOR: uncategorised, non-internal inflows. The
     ledger's own predicate, so the number on this step is the number the link
     lands on. Summed over currencies as a COUNT, which is safe; an amount would
     not be. */
  const openDeposits = (await scope.store.reports.transactionMatches({
    view: "uncategorised", direction: "in", q: null, categoryId: null,
    accountId: null, from: null, to: null, kind: null, bucket: null,
  })).reduce((n, m) => n + m.transactions, 0);

  const profile = (await getProfile(scope));
  const statedIncome = profile.preferences.netMonthlyIncome > 0;

  /* "Mostly categorised" rather than "all". Insisting on zero would leave the
     step permanently open — there is always a stray row — and a checklist that
     can never be finished is one people stop reading. */
  const categorisedEnough = spendRows > 0 && uncategorised / spendRows < 0.1;

  /* CONNECTING AND FETCHING ARE TWO DIFFERENT FACTS, and rolling them into
     one step told a reader with three working connections that they had not
     started. They had; nothing had been pulled through them yet. Worse, the
     only thing offered was a link to the settings page they had already been
     to — the actual next move was a Sync button somewhere else entirely. */
  const connected = connections > 0 || accounts > 0;

  const steps: OnboardingStep[] = [
    {
      id: "connect",
      /* CONNECTING IS NOW ONLY CONNECTING. This step used to offer both ways in
         — "or pick a file to upload" — and then handed over a single link to
         the Sources panel, which is where both happened to live. Upload has its
         own route and its own step below, so a title covering both would send
         half the readers who act on it to the wrong place. */
      title: "Connect a bank or broker",
      why: "Stored credentials let Khipu fetch new movements on its own, so the record keeps " +
        "itself current instead of waiting for your next export.",
      done: connected,
      href: "/sources/connections",
      cta: connected ? "Add another" : "Connect a source",
      detail: connections > 0
        ? `${connections} connected${accounts ? `, ${accounts} accounts` : ""}`
        : accounts > 0 ? `${accounts} accounts` : undefined,
    },
    {
      id: "fetch",
      title: "Fetch your transactions",
      why: "Connecting only opens the door. This is the step that actually brings the money " +
        "movements in, and everything else on the dashboard is worked out from them.",
      done: transactions > 0,
      // A button that DOES it, when there is something to sync. Sending someone
      // back to settings to hunt for Sync is the kind of thing that makes an
      // app feel like it was written for people who already know it.
      action: connections > 0 ? "sync" : undefined,
      /* NO FALLBACK ANY MORE, and removing it is the point. With nothing
         connected there is nothing to sync, and the honest next move is a file —
         which is now a step of its own, immediately below, with that exact title
         and destination. Keeping the fallback showed the majority reader two
         adjacent steps proposing the identical action in the identical words.
         Only the first undone step draws a button, so what was duplicated was the
         prose; the step below is the one that means it. */
      href: undefined,
      cta: connections > 0 ? "Sync now" : "Nothing to sync yet",
      detail: transactions > 0
        ? `${transactions.toLocaleString()} transactions in`
        : connections > 0 ? "connected, but nothing fetched yet" : undefined,
    },
    /* WHY HERE, third. Import and connect-then-fetch are two paths to one
       precondition — transactions exist — so Import belongs inside that group
       rather than after it, and ahead of every step that reads transactions.
       It goes at the END of the group rather than between `connect` and
       `fetch`, because those two are a pair: they were split apart to record
       that connecting and fetching are different facts, and putting a third
       step between them would undo the reason they are adjacent.

       Not first, either, though most institutions Khipu reads have no API and
       most readers will therefore live on this step. Moving it above `connect`
       would change what the checklist's first line means, and khipu-private#110 is an
       insertion. */
    {
      id: "import",
      title: "Import a statement from your bank",
      /* "Most", deliberately not "five of the seven". That count is right today
         and would go stale silently the first time an adapter lands — in a
         string nobody reviewing that adapter would think to open. */
      why: "Most of the institutions Khipu reads have no API, so their history arrives as a " +
        "file you export yourself. It is read on this machine, and you see what would be " +
        "added before anything is written.",
      done: statements > 0,
      href: "/sources/import",
      cta: statements > 0 ? "Import another" : "Import a statement",
      detail: statements > 0
        ? `${statements} ${statements === 1 ? "statement" : "statements"} imported`
        : undefined,
    },
    /* WHERE INCOME IS NAMED, before spending is sorted: a deposit can only be
       filed under a stream that exists, so this precedes the steps that file. The
       reader's own words are the point; Overview reads in them. */
    {
      id: "streams",
      title: "Name your income streams",
      why: "Salary, dividends, rent, side work. Naming where money comes from lets Overview " +
        "show income in your words, and lets each deposit be filed under the stream it " +
        "belongs to instead of being counted as one lump.",
      done: streams > 0,
      href: "/transactions/rules",
      cta: streams > 0 ? "Add another" : "Name a stream",
      detail: streams > 0 ? `${streams} ${streams === 1 ? "stream" : "streams"} named` : undefined,
    },
    {
      id: "categorise",
      title: "Check how your spending was sorted",
      why: "Groceries, rent, travel. Khipu sorts what it is sure of and asks you only about " +
        "the merchants it is not. Answer once per shop: \"These and future ones\" writes a " +
        "rule that files every other payment to it, \"Just these\" files only what is listed.",
      done: categorisedEnough && pendingModelRules === 0,
      /* THE REVIEW TAB, which reads `getNeedsReview` and writes through
         `settleReviewGroup`, `confirmRule` and the Rules Operations. A new write
         path here would be a second way to file the same row. */
      href: "/transactions/review",
      cta: "Review merchants",
      detail: [
        spendRows === 0 ? undefined
          : uncategorised === 0 ? "all sorted"
            : `${uncategorised.toLocaleString()} of ${spendRows.toLocaleString()} left`,
        pendingModelRules > 0
          ? `${pendingModelRules} ${pendingModelRules === 1 ? "rule" : "rules"} to confirm`
          : undefined,
      ].filter(Boolean).join(", ") || undefined,
    },
    /* A DEPOSIT IS NOT AUTOMATICALLY INCOME. A friend paying back a dinner, a
       refund from a shop and a transfer between your own accounts all arrive as
       money in. Counted as income they inflate the savings rate. Done needs
       transactions to exist: before any import nothing has been judged, and "no
       deposits to judge" would be a claim about data that is not there. */
    {
      id: "people",
      title: "Sort refunds and payments from people",
      why: "Money in is not always income: a refund, or a friend paying you back, is not " +
        "pay. Say which each deposit is (income, a refund, or not income) so it does " +
        "not inflate what you earn.",
      done: transactions > 0 && openDeposits === 0,
      href: "/transactions?view=uncategorised&direction=in",
      cta: "Sort deposits",
      detail: openDeposits > 0
        ? `${openDeposits.toLocaleString()} ${openDeposits === 1 ? "deposit" : "deposits"} to sort`
        : undefined,
    },
    {
      id: "income",
      title: "Tell Khipu your monthly take-home pay",
      why: "The amount that actually lands in your account each month, after tax. It is what " +
        "\"how much am I saving\" is measured against — without it, Khipu has to guess from " +
        "your deposits, and a bonus or a quiet month throws that off.",
      done: statedIncome,
      href: "/settings/financial-profile",
      cta: "Add take-home pay",
      detail: statedIncome ? "set" : "currently guessed from your deposits",
    },
    {
      id: "budget",
      title: "Set a monthly budget",
      why: "Decide what each category should cost, and Khipu tells you whether the plan adds " +
        "up. Skip it if you would rather just watch where the money goes — plenty of people " +
        "never budget and the rest of the app works fine without it.",
      done: budgets > 0,
      href: "/budget",
      cta: "Open budget",
      detail: budgets > 0 ? `${budgets} categories budgeted` : undefined,
    },
  ];

  return {
    steps,
    empty: transactions === 0,
    done: steps.filter((x) => x.done).length,
    total: steps.length,
  };
}
