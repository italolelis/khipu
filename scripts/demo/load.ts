/* ---------------------------------------------------------------------------
   LOAD THE DEMO HOUSEHOLD, THROUGH OPERATIONS ONLY.

   `scripts/seed-demo.ts` is the command; this is the work, separated so the
   unit suite can run exactly what the command runs against its throwaway store
   (`src/services/__tests__/demo-fixture.test.ts`). It reaches the database the
   way every driving adapter does — an Operation, as whatever Actor `ctx` names —
   so a demo row is validated, audited and refreshed exactly like a reader's own,
   and a fixture can never hold a shape the app itself would refuse to write.

   THE ORDER IS LOAD-BEARING, and each dependency is named where it bites:

     1. The legacy dashboard file FIRST. `seedFromDashboardFile` is the only
        writer of manual balances, reconstructed months and hand-held positions,
        and it REPLACES every holding the reader has — after the broker import
        it would wipe the depot. It also saves the profile row, which is what
        retires the first-run step.
     2. Categories and rules BEFORE the statements, so the importer files rows as
        they land, as it would for a reader who set rules up first.
     3. The statements, through stage → commit: the path an upload takes.
     4. Everything that points at an imported row or account: splits, the loan's
        overpayment, the equity payout, budgets, subscriptions, goals.

   WHAT IS LEFT OUT, AND WHY: anything only the network or a model can produce.
   Prices and FX (the command runs a price sync afterwards when it can), live
   quotes, logos, AI advice and proposals, an employer's financing news, a
   security's split history. A demo that faked those would be demonstrating a
   number Khipu cannot defend, which is the one thing this app refuses to do.
   And personal access tokens: minting one needs a recent interactive sign-in
   (`createToken`), which is the point of that gate, and a demo credential nobody
   asked for is not something to leave lying about.
--------------------------------------------------------------------------- */
import { OperationRefused, type Ctx } from "@/services/operation";
import { updateProfile } from "@/services/profile";
import { seedFromDashboardFile, stageImport, commitStagedImport } from "@/services/imports";
import { createCategory, getCategories } from "@/services/categories";
import { createRule, reapplyRules, seedStarterRules } from "@/services/rules";
import { getAccountsOverview } from "@/services/accounts";
import {
  applyTransferNetting, createManualTransaction, listTransactions, replaceTransactionSplits, updateTransaction,
} from "@/services/transactions";
import { acceptBudgets } from "@/services/budgets";
import {
  confirmSubscriptionProposals, createSubscription, getSubscriptionProposals, getSubscriptions, rematchSubscriptions,
  setSubscriptionKind,
} from "@/services/subscriptions";
import {
  addCost, addInstalment, addLoanEvent, chooseValuation, createLoan, createProperty, saveValuation, setInstalmentPaid,
} from "@/services/property";
import { addLiquidation, addTranche, createEmployer, createGrant } from "@/services/equity";
import { createGoal, createPension, createStateProvision } from "@/services/goals";
import type { Bucket } from "@/lib/schema";
import type { TransactionRow } from "@/lib/transactions/query";
import { addDays, monthDay, monthKey, type Ymd } from "./calendar";
import {
  DEMO_OWNER, EMPLOYER, EQUITY_PAYOUT, FORMER_EMPLOYER, HISTORY_MONTHS, LEIPZIG_LOAN, MONTHLY, OVERPAYMENT, demoStatements,
} from "./statements";

export type LoadOptions = { today: Ymd; log?: (line: string) => void };
export type DemoSummary = { imported: Array<{ file: string; message: string }>; steps: string[] };

/* ------------------------------------------------------------- categories */

/**
 * The tree, parents first. Names follow the German and international starter
 * packs (`lib/rules.ts` § STARTER_PACKS) so the demo looks like a reader who
 * took them, then added the few a household with a flat to let needs on top.
 */
const CATEGORIES: Array<{ name: string; bucket: Bucket; parent?: string }> = [
  { name: "Salary", bucket: "income" },
  { name: "Rental income", bucket: "income" },
  { name: "Tax refunds", bucket: "income" },
  { name: "Equity payouts", bucket: "income" },
  { name: "Housing", bucket: "fixed" },
  { name: "Rent", bucket: "fixed", parent: "Housing" },
  { name: "Mortgage", bucket: "fixed", parent: "Housing" },
  { name: "Leipzig flat costs", bucket: "fixed", parent: "Housing" },
  { name: "Utilities & telecom", bucket: "fixed" },
  { name: "Insurance", bucket: "fixed" },
  { name: "Transit", bucket: "fixed" },
  { name: "Fitness", bucket: "fixed" },
  { name: "Groceries & drugstore", bucket: "variable" },
  { name: "Health & pharmacy", bucket: "variable" },
  { name: "Dining & delivery", bucket: "variable" },
  { name: "Shopping & retail", bucket: "variable" },
  { name: "Gifts", bucket: "variable", parent: "Shopping & retail" },
  { name: "Travel", bucket: "variable" },
  { name: "Subscriptions & digital", bucket: "variable" },
  { name: "Transport (variable)", bucket: "variable" },
  { name: "Investing", bucket: "invest" },
  { name: "ETF savings plan", bucket: "invest", parent: "Investing" },
  { name: "Crypto", bucket: "invest", parent: "Investing" },
  { name: "Pension (Riester)", bucket: "invest", parent: "Investing" },
];

/** Pattern → category, by priority. Lower runs first; the first match wins. */
const RULES: Array<{ pattern: string; category?: string; internal?: true; priority: number }> = [
  { pattern: "/geldautomat|cash withdrawal/i", internal: true, priority: 2 },
  { pattern: "/sondertilgung/i", internal: true, priority: 3 },
  { pattern: "/american express/i", internal: true, priority: 4 },
  { pattern: "/gehalt|jahresbonus/i", category: "Salary", priority: 10 },
  { pattern: "/mieteingang/i", category: "Rental income", priority: 10 },
  { pattern: "/finanzamt/i", category: "Tax refunds", priority: 10 },
  { pattern: "/esop|rueckkauf/i", category: "Equity payouts", priority: 10 },
  { pattern: "/riester/i", category: "Pension (Riester)", priority: 10 },
  { pattern: "/trade republic/i", category: "ETF savings plan", priority: 12 },
  { pattern: "/^purchase of /i", category: "Crypto", priority: 12 },
  { pattern: "/musterbank|baufinanzierung/i", category: "Mortgage", priority: 15 },
  { pattern: "/hausgeld|grundsteuer/i", category: "Leipzig flat costs", priority: 15 },
  { pattern: "/wohnungsbau|\\bmiete\\b/i", category: "Rent", priority: 20 },
  { pattern: "/rundfunk|gez\\b|telekom|vodafone|vattenfall|stadtwerke/i", category: "Utilities & telecom", priority: 20 },
  { pattern: "/urban sports/i", category: "Fitness", priority: 20 },
  { pattern: "/haftpflicht|versicherung/i", category: "Insurance", priority: 22 },
  { pattern: "/deutsche ?bahn|\\bbvg\\b/i", category: "Transit", priority: 22 },
  { pattern: "/rewe|lidl|aldi|kaufland|edeka|dm[- ]drogerie|rossmann/i", category: "Groceries & drugstore", priority: 30 },
  { pattern: "/apotheke/i", category: "Health & pharmacy", priority: 30 },
  { pattern: "/pizzeria|kaffeehaus|lieferando|burgerladen|kebap|cafe |markthalle/i", category: "Dining & delivery", priority: 35 },
  { pattern: "/netflix|spotify|disney|apple\\.com\\/bill/i", category: "Subscriptions & digital", priority: 35 },
  { pattern: "/amazon|zalando|ikea|mediamarkt|buchhandlung|kaufhaus|thalia|manufactum/i", category: "Shopping & retail", priority: 35 },
  { pattern: "/booking\\.com|lufthansa|tap air|airbnb/i", category: "Travel", priority: 35 },
  { pattern: "/\\buber\\b/i", category: "Transport (variable)", priority: 35 },
];

/* --------------------------------------------- the legacy dashboard file */

/**
 * What only the old dashboard file can carry: the accounts with no adapter (a
 * savings account at a bank Khipu cannot read, a wallet), their balances, a
 * gold position held outside any broker, and six months from before the
 * statements begin, reconstructed from PDFs — which is what `periods` are for.
 */
function dashboardFile(today: Ymd) {
  const asOf = addDays(today, -1);
  const label = (m: number) =>
    new Date(`${monthKey(today, m)}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const months = Array.from({ length: 6 }, (_, i) => -HISTORY_MONTHS - 6 + i);
  return {
    meta: { owner: DEMO_OWNER, currency: "EUR" },
    accounts: [
      { id: "manual-tagesgeld", name: "Tagesgeld", institution: "Musterbank Direkt", kind: "savings", currency: "EUR",
        balance: 14_800, asOf, interestRate: 2.75, note: "Instant-access savings, the emergency fund." },
      { id: "manual-sparkonto-neubau", name: "Sparkonto Neubau", institution: "Musterbank Direkt", kind: "savings", currency: "EUR",
        balance: 21_350, asOf, interestRate: 2.1 },
      { id: "manual-reisekasse", name: "Reisekasse", institution: "Sparkasse Berlin", kind: "savings", currency: "EUR",
        balance: 3_120, asOf, interestRate: 0.25, note: "Earns almost nothing, on purpose: the idle-cash signal has something to say." },
      { id: "manual-wallet", name: "Wallet", kind: "cash", currency: "EUR", balance: 85.4, asOf },
    ],
    holdings: [
      { name: "Xetra-Gold", isin: "DE000A0S9GB0", value: 4_180, costBasis: 4_180, shares: 52 },
    ],
    periods: months.map((m) => ({
      id: monthKey(today, m), label: label(m), coverage: "full",
      coverageNote: "Reconstructed from the old bank's PDF statements.",
      netIncome: 4_210,
      lines: [
        { category: "Housing", bucket: "fixed", amount: 1_250 },
        { category: "Utilities & telecom", bucket: "fixed", amount: 138 },
        { category: "Insurance", bucket: "fixed", amount: 18 },
        { category: "Transit", bucket: "fixed", amount: 49 },
        { category: "Groceries & drugstore", bucket: "variable", amount: 410 + (m % 3) * 25 },
        { category: "Dining & delivery", bucket: "variable", amount: 240 },
        { category: "Shopping & retail", bucket: "variable", amount: 160 + (m % 2) * 90 },
        { category: "Investing", bucket: "invest", amount: 500 },
      ],
    })),
    /* NO `oneOffs`. A one-off tied to a month cannot be seeded: `one_offs.period_id`
       references `periods.id` (a UUID) while this file's `periodId` is the month key,
       and `views/Cashflow.tsx` compares against the key — so neither value both
       stores and shows. One with no month is legal, and then shows under EVERY month,
       which is the wrong lesson for a demo. Left out until the two ends agree (khipu-private#344). */
  };
}

/* ------------------------------------------------------------- the loader */

export async function loadDemo(ctx: Ctx, opts: LoadOptions): Promise<DemoSummary> {
  const { today } = opts;
  const log = opts.log ?? (() => {});
  const summary: DemoSummary = { imported: [], steps: [] };
  const step = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
    try {
      const out = await run();
      summary.steps.push(label);
      log(`✓ ${label}`);
      return out;
    } catch (e) {
      /* A REFUSAL is the fixture asking for something the app will not write: say which
         step, then stop. Anything else is a bug, and keeps its stack as the cause. */
      if (e instanceof OperationRefused) throw new OperationRefused(`demo fixture, step "${label}": ${e.message}`);
      throw new Error(`demo fixture, step "${label}" failed`, { cause: e });
    }
  };

  /* 1 ---- profile, manual accounts, older months, the gold */
  await step("profile, manual accounts and six reconstructed months", () =>
    seedFromDashboardFile(ctx, { raw: dashboardFile(today), fileName: "demo-dashboard.json" }));
  const retirementDate = `${Number(today.slice(0, 4)) + 29}-09-01`;
  await step("financial profile (Germany, tax answers, retirement plan)", () => updateProfile(ctx, {
    currency: "EUR", residence: "DE",
    taxAnswers: { income: 78_400, incomeIsTaxable: false, jointAssessment: false, churchTax: "0", taxClass: "1" },
    preferences: {
      netMonthlyIncome: MONTHLY.salaryAfter,
      retirementDate, targetRetirementIncome: 3_400, retirementMonthlyFunding: 600 + MONTHLY.riester,
      expectedRealReturn: 3, withdrawalRate: 3.5, emergencyMonths: 6, targetSavingsRate: 20,
    },
  }));

  /* 2 ---- categories and rules */
  const categoryId = new Map<string, string>();
  await step(`${CATEGORIES.length} categories`, async () => {
    for (const c of await getCategories(ctx)) if (c.parentId === null) categoryId.set(c.name, c.id);
    for (const c of CATEGORIES) {
      if (!c.parent && categoryId.has(c.name)) continue;        // the dashboard file already made it
      const made = await createCategory(ctx, { name: c.name, bucket: c.bucket, parentId: c.parent ? categoryId.get(c.parent)! : null });
      categoryId.set(c.name, made.id);
    }
  });
  await step("starter rules (trades are transfers, dividends are investment income)", () => seedStarterRules(ctx));
  await step(`${RULES.length} merchant rules`, async () => {
    for (const r of RULES) {
      await createRule(ctx, {
        pattern: r.pattern, priority: r.priority, marksInternal: !!r.internal,
        categoryId: r.category ? categoryId.get(r.category)! : null,
      });
    }
  });

  /* 3 ---- the statements */
  for (const f of demoStatements(today)) {
    await step(`import ${f.fileName}`, async () => {
      const staged = await stageImport(ctx, { fileName: f.fileName, bytes: new TextEncoder().encode(f.content), sourceId: "" });
      const out = await commitStagedImport(ctx, { id: staged.id });
      summary.imported.push({ file: f.fileName, message: out.message });
    });
  }
  /* RE-APPLIED BECAUSE THE CRYPTO IMPORT NEVER REACHES THE RULES: its debits are
     created by the reconciler, not `ingest`, so "Purchase of 0.001 BTC" lands with
     no category whatever rule already names it. A reader meets this as rows that
     file themselves only after the next rule edit. Remove with khipu-private#345. */
  await step("re-apply the rules to every imported row", () => reapplyRules(ctx));
  await step("pair transfers between the household's own accounts", () => applyTransferNetting(ctx));

  const accounts = (await getAccountsOverview(ctx)).accounts;
  const account = (re: RegExp) => {
    const a = accounts.find((x) => re.test(x.name));
    if (!a) throw new OperationRefused(`no account matching ${re} (have: ${accounts.map((x) => x.name).join(", ")})`);
    return a.id;
  };
  /** The first row the free-text search finds that `accept` takes: how a step points at an imported row. */
  const findTx = async (q: string, accept: (r: TransactionRow) => boolean = () => true): Promise<TransactionRow> => {
    const { rows } = await listTransactions(ctx, { filter: { view: "all", q }, limit: 200 });
    const found = rows.find(accept);
    if (!found) throw new OperationRefused(`no transaction matching "${q}"`);
    return found;
  };

  /* 4 ---- what points at imported rows */
  await step("split an online order between shopping and a gift", async () => {
    const order = await findTx("AMAZON", (r) => r.amount <= -40);
    const gift = -Math.round(Math.abs(order.amount) * 40) / 100;
    await replaceTransactionSplits(ctx, { id: order.id, parts: [
      { categoryId: categoryId.get("Shopping & retail")!, amount: Math.round((order.amount - gift) * 100) / 100 },
      { categoryId: categoryId.get("Gifts")!, amount: gift, note: "Birthday present for Sam" },
    ] });
  });
  await step("file one market-stall purchase by hand", async () => {
    const { id } = await findTx("KLEINANZEIGEN");
    await updateTransaction(ctx, { id, patch: { categoryId: categoryId.get("Shopping & retail")! } });
  });
  await step("a few cash purchases in the wallet", async () => {
    const wallet = account(/^wallet$/i);
    const cash: Array<[number, number, string, string]> = [
      [-3, -4.8, "Bäckerei Musterkorn", "Groceries & drugstore"],
      [-5, -23.5, "Wochenmarkt Musterplatz", "Groceries & drugstore"],
      [-9, -12, "Flohmarkt Musterplatz", "Shopping & retail"],
      [-12, -5, "Trinkgeld Friseur", "Shopping & retail"],
    ];
    for (const [days, amount, description, category] of cash) {
      await createManualTransaction(ctx, { accountId: wallet, date: addDays(today, days), amount, description,
        categoryId: categoryId.get(category)! });
    }
  });

  await step("monthly budgets", () => acceptBudgets(ctx, { picks: [
    { categoryId: categoryId.get("Groceries & drugstore")!, monthly: 480 },
    { categoryId: categoryId.get("Dining & delivery")!, monthly: 300 },
    { categoryId: categoryId.get("Shopping & retail")!, monthly: 220 },
    { categoryId: categoryId.get("Travel")!, monthly: 150 },
    { categoryId: categoryId.get("Subscriptions & digital")!, monthly: 45 },
  ] }));

  await step("confirm the subscriptions the history shows", async () => {
    /* ALL BUT TWO: Spotify and iCloud stay proposals, so the inbox has something to
       confirm or dismiss — detection is a feature to try, not only a result to see. */
    const found = await getSubscriptionProposals(ctx);
    const keys = [...found.active, ...found.ended].filter((p) => !/spotify|icloud/i.test(p.name)).map((p) => p.key);
    await confirmSubscriptionProposals(ctx, { keys });
    /* Detection finds everything that recurs; the reader decides what it IS. Rent and
       the electricity bill are cashflow with no decision attached (`lib/subscriptions/
       kinds.ts`), so they are filed as bills and drop off the subscriptions page. */
    for (const sub of await getSubscriptions(ctx)) {
      const kind = /wohnungsbau|musterbank|weg |stadt leipzig|vattenfall|telekom|rundfunk/i.test(sub.name) ? "bill"
        : /urban sports/i.test(sub.name) ? "membership" : null;
      if (kind) await setSubscriptionKind(ctx, { id: sub.id, kind });
    }
  });
  await step("a yearly insurance and a trial, entered by hand", async () => {
    const jan = Number(today.slice(5, 7)) === 1 && today.slice(8) < "14" ? today.slice(0, 4) : String(Number(today.slice(0, 4)) + 1);
    await createSubscription(ctx, { input: {
      name: "HUK-COBURG Haftpflicht", kind: "insurance", status: "active", amount: 74.4, currency: "EUR",
      cycle: "yearly", anchorOn: `${jan}-01-14`, noticeDays: 30, minTermMonths: 12, rollover: "term",
      categoryId: categoryId.get("Insurance")!, accountId: account(/^EUR$|wise/i), domain: "huk.de",
      note: "Personal liability. Cancellable a month before the renewal.",
    } });
    await createSubscription(ctx, { input: {
      name: "Duolingo Super", kind: "subscription", status: "trial", amount: 12.99, currency: "EUR", cycle: "monthly",
      trialEndsOn: addDays(today, 9), startedOn: addDays(today, -5), trialAmount: 0, domain: "duolingo.com",
      categoryId: categoryId.get("Subscriptions & digital")!,
    } });
    await rematchSubscriptions(ctx);
  });

  /* ---- property: a flat let in Leipzig, and a new build in Potsdam not yet handed over */
  const leipzigContract = monthDay(today, -51, 12);
  const leipzig = await step("the Leipzig flat", () => createProperty(ctx, { input: {
    name: "Altbauwohnung Leipzig-Lindenau", countryCode: "DE", region: "SN", use: "investment",
    address: "Musterstraße 12, 04177 Leipzig", areaSqm: 68, purchasePrice: 245_000,
    contractDate: leipzigContract, handoverDate: monthDay(today, -49, 1),
    note: "Let since handover. Hausgeld and Grundsteuer are paid from Wise.",
  } }));
  await step("its purchase costs", async () => {
    const paid = monthDay(today, -50, 3);
    for (const [kind, amount, paidOn] of [
      ["transfer-tax", 13_475, paid], ["notary", 3_920, paid], ["registry", 1_470, monthDay(today, -48, 20)],
      ["agent", 8_746.5, paid], ["loan-security", 1_150, paid], ["repair", 2_380, monthDay(today, -14, 9)],
    ] as const) {
      await addCost(ctx, { input: { propertyId: leipzig.id, kind, amount, paidOn } });
    }
  });
  await step("its annuity loan, with a special repayment linked to the Wise transfer", async () => {
    const made = await createLoan(ctx, { input: {
      propertyId: leipzig.id, name: "Annuitätendarlehen 4471-09", lender: "Musterbank AG", reference: "4471-09",
      principal: LEIPZIG_LOAN.principal, annualRate: LEIPZIG_LOAN.annualRate, method: "annuity",
      termMonths: LEIPZIG_LOAN.termMonths, firstPaymentOn: monthDay(today, -47, 1),
      fixedUntil: monthDay(today, 73, 30), overpayAllowancePct: 5,
    } });
    const { id: transactionId } = await findTx("Sondertilgung");
    await addLoanEvent(ctx, { input: {
      loanId: made.id, kind: "overpayment", date: monthDay(today, OVERPAYMENT.monthsFromAnchor, OVERPAYMENT.day),
      amount: OVERPAYMENT.amount, transactionId, note: "Sondertilgung, within the 5% a year the contract allows.",
    } });
  });
  await step("three valuations, the agent's chosen", async () => {
    await saveValuation(ctx, { input: { propertyId: leipzig.id, value: 255_000, method: "owner", asOf: monthDay(today, -26, 1),
      source: "Own estimate from neighbouring listings" } });
    const agent = await saveValuation(ctx, { input: { propertyId: leipzig.id, value: 279_000, low: 268_000, high: 292_000,
      method: "agent", asOf: monthDay(today, -5, 10), source: "Maklerbewertung Leipzig West" } });
    await saveValuation(ctx, { input: { propertyId: leipzig.id, value: 318_000, method: "model", asOf: monthDay(today, -2, 1),
      source: "Online estimate", basis: "Asking prices per m² in 04177" } });
    await chooseValuation(ctx, { propertyId: leipzig.id, valuationId: agent.id });
  });

  const potsdamContract = monthDay(today, -10, 8);
  const handover = monthDay(today, 9, 15);
  const potsdam = await step("the Potsdam new build", () => createProperty(ctx, { input: {
    name: "Neubau Potsdam, Haus B", countryCode: "DE", region: "BB", use: "home", areaSqm: 104,
    address: "Am Musterpark 4, 14469 Potsdam", purchasePrice: 389_000, contractDate: potsdamContract,
    completionDate: monthDay(today, 8, 30), handoverDate: handover,
    note: "Bought off-plan; paid in stages as the build progresses (MaBV).",
  } }));
  await step("its costs, one still to come", async () => {
    await addCost(ctx, { input: { propertyId: potsdam.id, kind: "transfer-tax", amount: 25_285, paidOn: monthDay(today, -9, 20) } });
    await addCost(ctx, { input: { propertyId: potsdam.id, kind: "notary", amount: 4_280, paidOn: monthDay(today, -9, 2) } });
    await addCost(ctx, { input: { propertyId: potsdam.id, kind: "registry", amount: 1_540, dueOn: addDays(handover, 30) } });
  });
  await step("its seven build-stage instalments, three paid", async () => {
    const stages: Array<[string, "instalment" | "handover", number, Ymd, boolean]> = [
      ["Start of works (30%)", "instalment", 116_700, monthDay(today, -8, 15), true],
      ["Shell complete (28%)", "instalment", 108_920, monthDay(today, -4, 10), true],
      ["Roof (5.6%)", "instalment", 21_784, monthDay(today, -1, 5), true],
      ["Windows and installations (14.7%)", "instalment", 57_183, monthDay(today, 2, 1), false],
      ["Screed and tiling (12%)", "instalment", 46_680, monthDay(today, 6, 1), false],
      ["Handover (6.2%)", "handover", 24_118, handover, false],
      ["Full completion (3.5%)", "instalment", 13_615, addDays(handover, 90), false],
    ];
    for (const [note, kind, baseAmount, dueOn, paid] of stages) {
      const made = await addInstalment(ctx, { input: { propertyId: potsdam.id, kind, dueOn, baseAmount, note } });
      if (paid) await setInstalmentPaid(ctx, { id: made.id, paidOn: dueOn, paidAmount: baseAmount });
    }
  });
  await step("its loan, drawn as the stages fall due", async () => {
    const made = await createLoan(ctx, { input: {
      propertyId: potsdam.id, name: "Baufinanzierung Neubau", lender: "Musterbank AG", principal: 320_000,
      annualRate: 3.45, method: "annuity", termMonths: 360, firstPaymentOn: monthDay(today, 10, 30),
      fixedUntil: monthDay(today, 190, 30),
    } });
    for (const [date, amount] of [[monthDay(today, -8, 15), 47_700], [monthDay(today, -4, 10), 108_920], [monthDay(today, -1, 5), 21_784]] as const) {
      await addLoanEvent(ctx, { input: { loanId: made.id, kind: "disbursement", date, amount } });
    }
  });

  /* ---- equity: options at the current employer, a buy-back at the last one */
  await step("employee equity at Northwind and Contoso", async () => {
    const current = await createEmployer(ctx, {
      name: EMPLOYER.replace(/ GmbH$/, ""), where: "Berlin", website: "northwind.example",
      price: { valuation: 180_000_000, fullyDilutedShares: 12_000_000, currency: "EUR", on: monthDay(today, -7, 15), source: "round" },
      note: "Series B priced the company; that round is the only share price on file.",
    });
    await createGrant(ctx, { employerId: current.id, kind: "vsop", units: 6_000, strike: 2.1, grantedOn: monthDay(today, -30, 1),
      currency: "EUR", vesting: { start: monthDay(today, -30, 1), cliffMonths: 12, totalMonths: 48, intervalMonths: 1 },
      note: "Joining grant." });
    await createGrant(ctx, { employerId: current.id, kind: "vsop", units: 1_500, strike: 9.8, grantedOn: monthDay(today, -6, 1),
      currency: "EUR", vesting: { start: monthDay(today, -6, 1), cliffMonths: 12, totalMonths: 48, intervalMonths: 3 },
      note: "Refresh after the promotion." });

    const former = await createEmployer(ctx, {
      name: FORMER_EMPLOYER.replace(/ GmbH$/, ""), where: "Hamburg", leftOn: monthDay(today, -31, 30),
      price: { sharePrice: 14.5, currency: "EUR", on: monthDay(today, -12, 1), source: "secondary" },
    });
    const esop = await createGrant(ctx, { employerId: former.id, kind: "esop", units: 2_400, strike: 3.2,
      grantedOn: monthDay(today, -66, 1), currency: "EUR", state: "partially-liquidated",
      note: "Vested in irregular tranches; the last one was forfeited on leaving." });
    for (const [months, units] of [[-54, 600], [-42, 600], [-36, 600]] as const) {
      await addTranche(ctx, { grantId: esop.id, vestsOn: monthDay(today, months, 1), units });
    }
    const { id: transactionId } = await findTx("ESOP Rueckkauf");
    await addLiquidation(ctx, { grantId: esop.id, units: EQUITY_PAYOUT.units, currency: "EUR", gross: EQUITY_PAYOUT.gross,
      amount: EQUITY_PAYOUT.net, receivedOn: monthDay(today, EQUITY_PAYOUT.monthsFromAnchor, EQUITY_PAYOUT.day), transactionId,
      note: "Company buy-back; tax withheld at source." });
    await addLiquidation(ctx, { grantId: esop.id, units: 300, currency: "EUR", gross: 3_390, dueOn: monthDay(today, 3, 30),
      note: "Second buy-back tranche, agreed but not yet paid." });
  });

  /* ---- pensions, the state pension, goals */
  await step("a Riester contract and the state pension", async () => {
    await createPension(ctx, { name: "Riester-Rente (Vorsorge AG)", kind: "Riester", currentValue: 12_480,
      valueDate: `${today.slice(0, 4)}-01-01` });
    await createStateProvision(ctx, { name: "Deutsche Rentenversicherung", amount: 1_460, period: "month",
      startsOn: retirementDate, currency: "EUR" });
  });
  await step("three goals, each funded by its own savings account", async () => {
    /* BY HAND, NOT `acceptGoalSuggestion`: the household's easy-access cash already
       covers six months, so the ladder rightly offers no emergency candidate to accept. */
    await createGoal(ctx, { name: "Emergency fund", target: 22_000, fundedBy: [account(/^tagesgeld$/i)] });
    await createGoal(ctx, { name: "Kitchen and furniture for the new build", target: 18_000, targetDate: handover,
      fundedBy: [account(/sparkonto neubau/i)] });
    await createGoal(ctx, { name: "Japan, next spring", target: 7_500, targetDate: monthDay(today, 6, 1),
      fundedBy: [account(/reisekasse/i)] });
  });

  return summary;
}
