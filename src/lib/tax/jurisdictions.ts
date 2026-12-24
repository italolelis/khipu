import {
  brazilMarginal, germanMarginal, portugalMarginal, ukMarginal, usMarginal,
} from "./marginal";
import type { Jurisdiction, PropertyPack, TaxAnswers } from "./types";
/* --- #46 --- */
import type { FormsPack } from "./types";
/* --- #48 --- */
/* --- #50 --- */
import { GERMAN_YEAR_END } from "./germany/year-end";
/* --- end #50 --- */
import { ANLAGE_V_2025, ANLAGE_V_DOCUMENTS, ANLAGE_V_LINES } from "./germany-property";
/* --- end #48 --- */
/* --- #47 --- */
import {
  GERMAN_BASISZINS, GERMAN_CLASSIFICATION_BRIEF, GERMAN_CLASSIFICATION_FROM_ASSET_CLASS, GERMAN_CLASSIFICATIONS, INVESTMENT_DOCUMENTS, INVESTMENT_LINE_MAPS, INVESTMENT_LINES,
} from "./germany/investments";
/* --- end #47 --- */
/* --- #49 --- */
import {
  CRYPTO_DOCUMENTS, CRYPTO_LINE_MAPS, CRYPTO_LINES, GERMAN_CRYPTO_PERIOD_YEARS, GERMAN_LIMITS,
} from "./germany/crypto";
/* --- end #49 --- */
/* --- #56 --- */
import { GERMAN_WORK_EXPENSE_RULES, GERMAN_WORK_LIMITS } from "./germany/work-expenses";
/* --- end #56 --- */
/* --- #60 --- */
import { ANLAGE_N_DOCUMENTS, ANLAGE_N_LINES, GERMAN_WORK_ITEM_KINDS } from "./germany/work-items";
/* --- end #60 --- */
/* --- #62 --- */
import { GERMAN_WORK_EXPENSE_PROMPT } from "./germany/work-expense-prompt";
/* --- end #62 --- */
/* --- end #46 --- */

/** Asked by every jurisdiction that estimates a rate. */
const incomeField = (label: string, help: string) =>
  ({ key: "income", type: "money" as const, label, help });

/* ---------------------------------------------------------------------------
   The packs.

   Each is deliberately short. The goal is to give the analysis the right
   VOCABULARY and the right things to check — not to encode a tax code. Every
   figure carries the year it was checked, because statutory allowances move
   and a confidently stale number is the failure mode to avoid.
--------------------------------------------------------------------------- */

/**
 * The fallback, and the one that matters most for correctness.
 *
 * When the residence is unknown, the analysis must say nothing about tax at
 * all. Guessing a jurisdiction is worse than omitting one: advice framed
 * around an allowance the user does not have reads as authoritative and is
 * simply false.
 */
/* All sixteen, because a reader in Bremen should not have to look up Hessen's
   rate and correct it. Verified against the statutory rates for 2026; the year
   is on the pack so staleness is visible rather than assumed away. */
const GERMANY_PROPERTY: PropertyPack = {
  reviewedYear: 2026,
  regions: [
    { code: "BY", name: "Bayern", transferTaxPct: 3.5 },
    { code: "BW", name: "Baden-Württemberg", transferTaxPct: 5 },
    { code: "NI", name: "Niedersachsen", transferTaxPct: 5 },
    { code: "RP", name: "Rheinland-Pfalz", transferTaxPct: 5 },
    { code: "ST", name: "Sachsen-Anhalt", transferTaxPct: 5 },
    { code: "TH", name: "Thüringen", transferTaxPct: 5 },
    { code: "HB", name: "Bremen", transferTaxPct: 5.5 },
    { code: "HH", name: "Hamburg", transferTaxPct: 5.5 },
    { code: "SN", name: "Sachsen", transferTaxPct: 5.5 },
    { code: "BE", name: "Berlin", transferTaxPct: 6 },
    { code: "HE", name: "Hessen", transferTaxPct: 6 },
    { code: "MV", name: "Mecklenburg-Vorpommern", transferTaxPct: 6 },
    { code: "BB", name: "Brandenburg", transferTaxPct: 6.5 },
    { code: "NW", name: "Nordrhein-Westfalen", transferTaxPct: 6.5 },
    { code: "SL", name: "Saarland", transferTaxPct: 6.5 },
    { code: "SH", name: "Schleswig-Holstein", transferTaxPct: 6.5 },
  ],
  costs: [
    {
      kind: "transfer-tax", localName: "Grunderwerbsteuer",
      byRegion: true, patterns: ["grunderwerbsteuer", "grunderwerb"],
      note: "Set by the Bundesland and charged on the price. A separately itemised "
        + "fitted kitchen or furniture is movable and outside the base, as is a "
        + "maintenance reserve taken over with a flat — both only if the contract "
        + "itemises them.",
    },
    {
      kind: "notary", localName: "Notar — Kaufvertrag",
      typicalPctRange: [0.8, 1.5], patterns: ["notar", "kaufvertrag"],
      note: "Statutory and DEGRESSIVE, so the percentage falls as the price rises — "
        + "the familiar '1.5%' overstates it above about half a million. Enter the "
        + "invoice rather than a percentage where you have it.",
    },
    {
      kind: "registry", localName: "Grundbuch — Eigentumsumschreibung",
      typicalPctRange: [0.3, 0.6], patterns: ["grundbuch", "amtsgericht"],
      note: "Court fee for putting the property in your name.",
    },
    {
      kind: "agent", localName: "Maklerprovision",
      typicalPctRange: [0, 3.57], patterns: ["makler", "provision"],
      note: "Since December 2020 a consumer buyer of a flat or house cannot be "
        + "charged more than the seller pays, so the practical ceiling is half the "
        + "total. New-builds bought from the developer are frequently commission-free.",
    },
    {
      kind: "property-tax", localName: "Grundsteuer",
      patterns: ["grundsteuer"],
      note: "The ANNUAL municipal charge on owning the property, reformed from 2025 and "
        + "now assessed on the Grundsteuerwert rather than the old Einheitswert. Not a "
        + "purchase cost: it is charged every year for as long as the property is owned. "
        + "DO NOT CONFUSE IT WITH GRUNDERWERBSTEUER, which is a one-off duty on the "
        + "transfer and IS part of what the property cost. The two differ by four "
        + "letters and by their entire treatment.",
    },
    {
      kind: "loan-security", localName: "Notar/Grundbuch — Grundschuld",
      typicalPctRange: [0.4, 0.6], patterns: ["grundschuld", "hypothek"],
      note: "SEPARATE FROM THE PURCHASE FEES even though it lands on the same "
        + "invoice: this registers the lender's security, so it is a cost of "
        + "borrowing rather than part of what the property cost. TWO LENDERS "
        + "usually means two charges and two sets of fees.",
    },
    {
      kind: "loan-interest", localName: "Schuldzinsen",
      /* THE STATUTE'S WORDS MATCH ALONE: "Schuldzinsen" (§9 Abs. 1 Satz 3 Nr. 1
         EStG), and the interest a lender charges on an undrawn loan,
         "Bereitstellungszinsen". "Zinsen" alone is far too common (an overdraft's
         "Sollzinsen", a savings account's), so it counts only beside one of the
         property's own loans: a German lender books interest alone as
         "Darl.-Leistung <account> Zinsen <amount>". "Darlehen" is NOT a pattern:
         a payout ("Auszahlung Darlehen") and a repayment are the loan itself, so
         they veto the match rather than make it. */
      patterns: ["schuldzinsen", "darlehenszinsen", "bereitstellungszinsen"],
      loanPatterns: ["zinsen"],
      excludes: ["tilgung", "auszahlung"],
      boundToLoan: true,
      recurring: true,
      note: "Interest paid on a loan that bought or improved the property, including "
        + "commitment interest on an amount not yet drawn. Never the repayment of the "
        + "loan itself, which is why a debit that also names Tilgung is left for you.",
    },
    {
      kind: "service-charge", localName: "Hausgeld / Nebenkosten",
      /* NOT "nebenkosten", THOUGH IT IS THE COMMONEST WORD FOR THIS CHARGE.
         Patterns are matched as substrings, and "Kaufnebenkosten" is the German
         term for the incidental costs of BUYING — the acquisition bucket — so the
         short form would file a purchase fee as a running cost and understate the
         cost base every time. Exactly the failure this kind was added to prevent,
         arriving from the other direction. "Wohngeld" is out for its own reason:
         it is also the name of the state housing benefit. */
      patterns: ["hausgeld", "betriebskosten", "wohnungseigentum"],
      note: "The monthly charge for running the building, set by the owners' "
        + "association. A RUNNING cost, so it never enters the cost base — and "
        + "the part covering the sinking fund (Instandhaltungsr\u00fccklage) is "
        + "money still owned collectively rather than spent, which this app does "
        + "not attempt to separate.",
    },
  ],
  holdingPeriod: {
    years: 10, label: "Tax-free sale", localName: "Spekulationsfrist", from: "contract",
    note: "A private sale after ten years is generally outside income tax. The clock "
      + "runs from the NOTARISED CONTRACT date, not completion, handover or "
      + "registration. Selling inside it also claws back depreciation already taken.",
  },
  brief:
    "Germany. Buying costs are substantial and mostly capitalised: transfer duty at "
    + "3.5–6.5% depending on the Bundesland, notary and registry fees that are statutory "
    + "and fall as a percentage with price, and agent commission capped for consumer "
    + "buyers since December 2020. Fees for registering the lender's charge are a "
    + "FINANCING cost, not part of what the asset cost. Only the building depreciates — "
    + "never the land — so the split matters. Two lenders on one purchase is common, and "
    + "their fixed-rate periods do not expire together; the balance outstanding when each "
    + "one ends is the figure that decides whether the purchase survives. A private sale "
    + "after ten years from the notarised contract is generally outside income tax.",
};

/* Rates here are municipal and vary, so the templates carry ranges rather than a
   figure the app would be asserting on a município's behalf. */
const BRAZIL_PROPERTY: PropertyPack = {
  reviewedYear: 2026,
  regions: [],
  costs: [
    {
      kind: "transfer-tax", localName: "ITBI",
      typicalPctRange: [2, 3], patterns: ["itbi"],
      note: "Municipal, charged on the assessed value, and payable BEFORE the transfer "
        + "can be registered. The rate is set by the município — check yours.",
    },
    {
      kind: "property-tax", localName: "IPTU",
      patterns: ["iptu"],
      note: "Imposto Predial e Territorial Urbano — the ANNUAL municipal charge on "
        + "owning urban property, set by each município and usually payable either in "
        + "one discounted sum or in instalments through the year. Not part of what the "
        + "property cost; ITBI is the one-off transfer duty and that one is.",
    },
    {
      kind: "service-charge", localName: "Condomínio",
      patterns: ["condominio", "condomínio", "taxa condominial"],
      note: "The monthly charge for running the building, set by the assembleia. "
        + "A RUNNING cost and never part of what the property cost. PRIVATE, which "
        + "is what separates it from IPTU above — the two are often paid in the "
        + "same month to different people, and only one of them is a tax.",
    },
    {
      kind: "registry", localName: "Escritura e registro",
      typicalPctRange: [1, 1.5], patterns: ["cartorio", "cartório", "registro de imoveis", "escritura"],
      note: "State fee tables, progressive by value. Where the purchase is financed the "
        + "loan contract itself can stand in for the deed, so only registration is paid "
        + "— a financed purchase costs less here than a cash one.",
    },
  ],
  brief:
    "Brazil. An off-plan purchase is paid directly to the construction company in "
    + "instalments through the build, with a large balance falling due at handover that "
    + "is either paid in cash or refinanced. THE INSTALMENTS AND THAT BALANCE ARE "
    + "INDEX-LINKED to a construction-cost series during the build, so what is owed rises "
    + "month by month and the balloon grows quietly for years — never treat a contract "
    + "figure as the current one. Mortgages are usually constant-principal rather than "
    + "constant-payment, so the instalment falls over time and total interest is lower "
    + "than an equivalent annuity. The instalment also carries insurance and an "
    + "administration fee beyond principal and interest. The acquisition cost is NOT "
    + "inflation-adjusted for capital-gains purposes, so a long hold is taxed on a gain "
    + "that is partly inflation.",
};

export const GENERIC: Jurisdiction = {
  code: "XX",
  name: "Not specified",
  currency: "EUR",
  locale: "en-GB",
  brief:
    "The investor's tax residence is not known. Do NOT reason about tax: no allowances, " +
    "no wrappers, no holding periods, no withholding. If a finding would depend on tax " +
    "treatment, say that it depends on their jurisdiction and that the jurisdiction has " +
    "not been set, rather than assuming one.",
  allowances: [],
  reviewedYear: 2026,
  fields: [],
};

/* --- #46 GERMANY'S FORMS ---------------------------------------------------
   The forms a resident's investments, lettings and work purchases reach, and
   nothing else: Anlage KAP (capital income), KAP-INV (investment funds), SO (private
   sales and other income, which is where crypto goes), V (letting) and N (the
   work items of employment, #60).

   EACH SLICE ADDS ITS FORM'S LINES with their rules, their per-year numbers and
   their documents, so a form with none yet says it has none, which is true,
   rather than carrying a line it cannot fill. Anlage V's (#48) are in
   `germany-property.ts`; only 2025's numbers are declared, because a year's
   layout is read from that year's official form and last year's is never lent.
   Sources for everything here: docs/research/tax-germany-research.md. */
const GERMANY_FORMS: FormsPack = {
  reviewedYear: 2026,
  /* "Cent-Beträge runden Sie zu Ihren Gunsten auf volle Euro-Beträge auf oder ab, es
     sei denn, die Vordrucke sehen ausdrücklich die Eintragung von Cent-Beträgen vor."
     Each line says which way it rounds, read off the 2025 forms' fields (",–" is
     whole euros, "EUR Ct" takes cents); docs/research/tax-germany-research.md. */
  rounding: { authority: "Anleitung zur Einkommensteuererklärung 2025, So füllen Sie die Vordrucke aus" },
  forms: [
    { key: "KAP", name: "Anlage KAP", plain: "Capital income", reading: "investments" },
    { key: "KAP-INV", name: "Anlage KAP-INV", plain: "Investment funds", reading: "investments" },
    { key: "SO", name: "Anlage SO", plain: "Private sales and other income", reading: "investments" },
    /* One per let property, as the form is filed: each has its own lines, ticks and documents. */
    { key: "V", name: "Anlage V", plain: "Letting", reading: "property", per: "property" },
    /* --- #60 --- Employment: the work items bought for the job, and the wage lines the certificate states. */
    { key: "N", name: "Anlage N", plain: "Employment", reading: "employment" },
    /* --- end #60 --- */
  ],
  lines: [
    /* --- #48 --- */
    ...ANLAGE_V_LINES,
    /* --- end #48 --- */
    /* --- #47 --- */
    ...INVESTMENT_LINES,
    /* --- end #47 --- */
    /* --- #49 --- */
    ...CRYPTO_LINES,
    /* --- end #49 --- */
    /* --- #60 --- */
    ...ANLAGE_N_LINES,
    /* --- end #60 --- */
  ],
  lineMaps: {
    /* --- #48 --- */
    2025: { ...ANLAGE_V_2025, /* #47 */ ...INVESTMENT_LINE_MAPS[2025], /* #49 */ ...CRYPTO_LINE_MAPS[2025] },
    /* --- end #48 --- */
    /* --- #47 --- KAP and KAP-INV's 2024 numbers; Anlage V's 2024 are not declared */
    2024: { ...INVESTMENT_LINE_MAPS[2024] },
    /* --- end #47 --- */
  },
  matching: {
    /* Per depot, which is how the banks apply it and how the tax office reads it:
       one security at two brokers is two queues. */
    security: { order: "FIFO", scope: "ACCOUNT", authority: "§20 Abs. 4 Satz 7 EStG" },
    /* Per wallet, the simplification the 2025 letter allows. */
    crypto: { order: "FIFO", scope: "ACCOUNT", authority: "BMF 06.03.2025" },
  },
  /* The base rate the Vorabpauschale is computed from, published each January
     for that year. 2027's is not out yet, so there is no row for it. #47: every
     year since the 2018 regime, each with its BMF letter, in `germany/investments.ts`. */
  rates: [...GERMAN_BASISZINS],
  documents: {
    /* --- #48 --- */
    ...ANLAGE_V_DOCUMENTS,
    /* --- end #48 --- */
    /* --- #47 --- */
    ...INVESTMENT_DOCUMENTS,
    /* --- end #47 --- */
    /* --- #49 --- */
    ...CRYPTO_DOCUMENTS,
    /* --- end #49 --- */
    /* --- #60 --- */
    ...ANLAGE_N_DOCUMENTS,
    /* --- end #60 --- */
  },
  /* --- #49 --- */
  limits: [...GERMAN_LIMITS, ...GERMAN_WORK_LIMITS],
  /* --- end #49 --- */
  /* --- #56 --- */
  workExpenseRules: GERMAN_WORK_EXPENSE_RULES,
  /* --- end #56 --- */
  /* --- #60 --- */
  workItemKinds: GERMAN_WORK_ITEM_KINDS,
  /* --- end #60 --- */
  /* --- #62 --- */
  workExpensePrompt: GERMAN_WORK_EXPENSE_PROMPT,
  /* --- end #62 --- */
  /* Joint creditors are entitled in equal shares unless something else is
     agreed, which is the presumption a joint account starts from. */
  jointAccountShare: { share: 0.5, authority: "§430 BGB" },
  /* --- #47 --- */
  classifications: GERMAN_CLASSIFICATIONS,
  classificationBrief: GERMAN_CLASSIFICATION_BRIEF,
  classificationFromAssetClass: GERMAN_CLASSIFICATION_FROM_ASSET_CLASS,
  /* --- end #47 --- */
  /* --- #50 --- */
  yearEnd: GERMAN_YEAR_END,
  /* --- end #50 --- */
};
/* --- end #46 --- */

/** The reader's own answer to the joint-assessment question; a stored answer may be text. */
const germanJointAnswer = (a: TaxAnswers): boolean | undefined =>
  a.jointAssessment === true || a.jointAssessment === "true" ? true
    : a.jointAssessment === false || a.jointAssessment === "false" ? false
      : undefined;

export const GERMANY: Jurisdiction = {
  code: "DE",
  name: "Germany",
  property: GERMANY_PROPERTY,
  /* --- #46 --- */
  forms: GERMANY_FORMS,
  /* --- end #46 --- */
  currency: "EUR",
  locale: "de-DE",
  brief:
    "German tax resident. Investment income (Kapitalerträge) is taxed at a flat 25% " +
    "Abgeltungsteuer plus 5.5% Solidaritätszuschlag on that tax, plus church tax where " +
    "applicable. Points worth checking against the data: whether the Sparerpauschbetrag " +
    "is being used, and whether a Freistellungsauftrag is filed with each broker — the " +
    "allowance is per person, not per broker, so holding accounts at two brokers means " +
    "splitting it deliberately. Accumulating funds attract Vorabpauschale, an annual " +
    "advance levy on notional gains, which needs cash available in January. Equity funds " +
    "get 30% Teilfreistellung. Unlike property, securities have NO Spekulationsfrist — " +
    "holding longer does not make a gain tax free. Losses are ring-fenced by type, and " +
    "equity (Aktien) losses can only offset equity gains.",
  allowances: [
    {
      key: "sparer-pauschbetrag",
      label: "Annual investment income allowance", localName: "Sparerpauschbetrag",
      amount: 1000, jointAmount: 2000, currency: "EUR",
      note: "Per person and per year, 2,000 for a jointly assessed couple. Claimed by filing " +
            "a Freistellungsauftrag with each broker; unclaimed allowance is not refunded " +
            "automatically, it has to be recovered through the annual return.",
    },
  ],
  reviewedYear: 2026,
  /* --- #158 --- */
  /* DESTATIS, AFTER THE SUMMER 2026 REVISION. The national accounts' household
     saving rate (Sparquote) for 2025 is 10.1%, revised from 10.3% when occupational
     pension claims were added to both saving and disposable income:
     https://www.destatis.de/DE/Themen/Wirtschaft/Volkswirtschaftliche-Gesamtrechnungen-Inlandsprodukt/sommerueberarbeitung-2026.html
     (published 25 August 2026, updated 30 September 2026; table "Sparquote in
     Prozent", 2025 new result 10,1). Earlier vintages read 10.3% and 10.5%; this is
     the latest Destatis states. A later revision replaces it here, never in a
     snapshot already wrapped. */
  benchmarks: {
    householdSavingRate: {
      value: 10.1,
      period: "2025",
      source: "Destatis",
      url: "https://www.destatis.de/DE/Themen/Wirtschaft/Volkswirtschaftliche-Gesamtrechnungen-Inlandsprodukt/sommerueberarbeitung-2026.html",
      published: "2026-08-25",
      measures: "household saving divided by disposable income, both including occupational pension claims",
    },
  },
  /* --- end #158 --- */
  /* §23 EStG, and the rule this whole feature turns on. A private disposal of a
     coin held more than a year is a `privates Veräußerungsgeschäft` outside the
     scope — which is emphatically NOT how securities are treated here, where the
     flat rate applies however long they were held. That asymmetry is why the
     field is crypto-specific rather than one period per jurisdiction. */
  cryptoHoldingPeriod: {
    years: GERMAN_CRYPTO_PERIOD_YEARS, // #49: one figure, read by the SO rules too
    label: "Outside income tax on a private sale",
    localName: "Spekulationsfrist",
    authority: "§23 EStG",
    note: "A private disposal of a coin held longer than one year is generally outside "
      + "income tax. The clock runs from ACQUISITION. Staking or lending the coin can "
      + "change what applies, and this app does not model either — so a passed period is "
      + "a date reached, not a conclusion about a particular sale.",
  },
  fields: [
    incomeField(
      "Annual income",
      "Best figure: the zu versteuerndes Einkommen from your last Steuerbescheid. " +
      "Gross salary also works — it will be converted, less precisely.",
    ),
    { key: "incomeIsTaxable", type: "boolean",
      label: "That figure is already my taxable income (zvE)",
      help: "Leave off if you entered gross salary." },
    { key: "jointAssessment", type: "boolean",
      label: "Jointly assessed with a spouse (Zusammenveranlagung)",
      help: "Splitting halves the income the rate is read at — usually the single " +
            "biggest factor in a German household's marginal rate." },
    { key: "churchTax", type: "choice", label: "Church tax", optional: true,
      options: [
        { value: "0", label: "None" },
        { value: "8", label: "8% — Bayern, Baden-Württemberg" },
        { value: "9", label: "9% — everywhere else" },
      ] },
    { key: "taxClass", type: "choice", label: "Tax class (Steuerklasse)", optional: true,
      help: "Affects monthly withholding, not the annual rate — recorded for context only.",
      options: [
        { value: "1", label: "I — single" },
        { value: "2", label: "II — single parent" },
        { value: "3", label: "III — married, higher earner" },
        { value: "4", label: "IV — married, similar earnings" },
        { value: "5", label: "V — married, lower earner" },
        { value: "6", label: "VI — second job" },
      ] },
  ],
  /* ONLY THE EXPLICIT ANSWER APPLIES THE JOINT ALLOWANCE. Class III and IV are the married
     classes, but the class is a withholding choice: a couple in them may still file
     separately, and reading the class as "joint" told a separately-assessed couple that
     room went unused under an allowance they do not have. Class I and II are single, so
     they leave the single allowance in force; everything else is unknown. */
  jointlyAssessed: (a) => {
    const answer = germanJointAnswer(a);
    if (answer !== undefined) return answer;
    if (a.taxClass === "1" || a.taxClass === "2") return false;
    return undefined;
  },
  marginal: germanMarginal,
};

export const BRAZIL: Jurisdiction = {
  code: "BR",
  name: "Brazil",
  property: BRAZIL_PROPERTY,
  currency: "BRL",
  locale: "pt-BR",
  brief:
    "Brazilian tax resident. Worldwide income is reportable, and foreign assets must be " +
    "declared annually on the Declaração de Bens. Points worth checking: gains on Brazilian " +
    "listed shares are exempt below a monthly disposal threshold, which rewards spreading a " +
    "sale across months; funds are subject to come-cotas, a semi-annual withholding in May " +
    "and November that quietly reduces the compounding base; FIIs distribute monthly and " +
    "those distributions are generally exempt for individuals meeting the holding conditions, " +
    "which makes them behave very differently from an accumulating fund. Foreign holdings " +
    "fall under the offshore regime with its own annual taxation, so an accumulating ETF " +
    "abroad no longer defers tax the way it once did.",
  allowances: [
    {
      label: "Monthly exemption on share disposals", localName: "Isenção mensal de ações",
      amount: 20000, currency: "BRL",
      note: "Gains are exempt where total disposals of Brazilian listed shares in a calendar " +
            "month stay below this. Does not apply to FIIs or day trading.",
    },
  ],
  reviewedYear: 2026,
  fields: [
    incomeField("Annual taxable income (BRL)", "Rendimentos tributáveis for the year."),
    { key: "regime", type: "choice", label: "Declaration regime",
      options: [
        { value: "simplificado", label: "Simplificado — 20% standard deduction" },
        { value: "completo", label: "Completo — itemised deductions" },
      ] },
  ],
  marginal: brazilMarginal,
};

export const UNITED_KINGDOM: Jurisdiction = {
  code: "GB",
  name: "United Kingdom",
  currency: "GBP",
  locale: "en-GB",
  brief:
    "UK tax resident. Points worth checking: whether the ISA allowance is being used before " +
    "taxable accounts, since ISA growth and withdrawals are entirely tax free; whether " +
    "pension contributions are capturing available relief; the dividend allowance and the " +
    "capital gains annual exempt amount, both of which have been cut sharply in recent " +
    "years so unwrapped holdings generate liabilities that they did not used to. Offshore " +
    "funds without UK reporting status are taxed as income rather than capital gains, which " +
    "is a meaningful trap for EU-domiciled ETFs.",
  allowances: [
    { label: "ISA allowance", amount: 20000, currency: "GBP", wrapper: true,
      note: "Per tax year, across all ISA types. Unused allowance does not carry forward." },
  ],
  reviewedYear: 2026,
  fields: [
    incomeField("Annual income (GBP)", "Gross, before the personal allowance."),
    { key: "country", type: "choice", label: "Where you are resident",
      help: "Scotland sets its own income tax bands and they differ materially.",
      options: [
        { value: "ewni", label: "England, Wales or Northern Ireland" },
        { value: "scotland", label: "Scotland" },
      ] },
  ],
  marginal: ukMarginal,
};

export const UNITED_STATES: Jurisdiction = {
  code: "US",
  name: "United States",
  currency: "USD",
  locale: "en-US",
  brief:
    "US tax resident. Points worth checking: whether tax-advantaged space (401(k), IRA, HSA) " +
    "is being filled before taxable brokerage; asset location, since bonds and REITs are " +
    "markedly less efficient in a taxable account; the long-term versus short-term capital " +
    "gains boundary at one year; tax-loss harvesting and the 30-day wash-sale rule. Note " +
    "that non-US domiciled funds are PFICs and punitively taxed, so a US person should not " +
    "be holding UCITS ETFs at all.",
  allowances: [],
  reviewedYear: 2026,
  /* IRC §1222. Not an exemption like Germany's — the gain is taxable either side
     of the line — but it is unambiguously "treated differently", which is what
     the term means here, and the rate difference is large. A DATE, as everywhere
     else in this app: the rate itself is not stated, because stating one would
     make this a tax figure and it is not the app's to give. */
  cryptoHoldingPeriod: {
    years: 1,
    label: "Long-term rather than short-term capital gain",
    authority: "IRC §1222",
    note: "A disposal after more than one year is a long-term capital gain, taxed on a "
      + "different schedule from a short-term one. Both are taxable; the boundary changes "
      + "which schedule applies and nothing here says what either rate is.",
  },
  fields: [
    incomeField("Annual gross income (USD)", "Before the standard deduction."),
    { key: "filingStatus", type: "choice", label: "Filing status",
      options: [
        { value: "single", label: "Single" },
        { value: "joint", label: "Married filing jointly" },
        { value: "head", label: "Head of household" },
      ] },
    { key: "stateRate", type: "money", label: "State income tax rate (%)", optional: true,
      help: "Leave blank in a state with no income tax. Enter the top rate you pay." },
  ],
  marginal: usMarginal,
};

export const PORTUGAL: Jurisdiction = {
  code: "PT",
  name: "Portugal",
  currency: "EUR",
  locale: "pt-PT",
  brief:
    "Portuguese tax resident. Investment gains are generally taxed at a flat 28%, with the " +
    "option to aggregate with other income where that is favourable. Points worth checking: " +
    "gains on assets held over 24 months receive partial relief for higher-income taxpayers; " +
    "there is no equivalent of a German-style annual advance levy, so accumulating funds do " +
    "defer tax; and holdings in jurisdictions on the blacklist are taxed at 35%.",
  allowances: [],
  reviewedYear: 2026,
  fields: [
    incomeField("Annual taxable income (EUR)", "Rendimento coletável."),
    { key: "jointAssessment", type: "boolean", label: "Jointly assessed with a spouse" },
  ],
  marginal: portugalMarginal,
};

export const JURISDICTIONS: Jurisdiction[] = [
  GERMANY, BRAZIL, UNITED_KINGDOM, UNITED_STATES, PORTUGAL,
];
