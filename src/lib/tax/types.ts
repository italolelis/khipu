/* ---------------------------------------------------------------------------
   Jurisdiction packs.

   Tax reasoning is genuinely useful and genuinely local. Baking one country's
   rules into a prompt makes the analysis wrong for everyone else — and wrong
   confidently, which is worse than silent, because a model handed
   "Sparerpauschbetrag EUR 1,000" will cheerfully apply it to a user in São
   Paulo.

   Each jurisdiction is therefore a small self-describing module:

     brief       prose the analysis layer hands to a model
     allowances  the few figures worth naming, each dated
     fields      WHAT TO ASK the user — declared by the pack
     marginal    how to turn those answers into a marginal rate

   `fields` is what stops the settings page becoming a form carrying every
   country's questions at once. The pack declares its own inputs; the UI renders
   exactly those and nothing else, so adding a country adds no UI code.

   WHAT THESE PACKS ARE NOT: a tax engine. `marginal` estimates the rate on the
   NEXT unit of income, for framing figures after tax. It computes no liability,
   and every result carries its own caveats.
--------------------------------------------------------------------------- */

export type Allowance = {
  /** The stable name a rule asks for it by (`YearEndFacts.allowance`), so a rule never reads one by its place in the list. */
  key?: string;
  label: string;
  /** Native name, so the user can search for it in their own paperwork. */
  localName?: string;
  amount?: number;
  currency?: string;
  /**
   * Money can be PUT INTO this, per period, up to `amount` — a savings wrapper.
   *
   * ABSENT ON AN EXEMPTION. Germany's Sparerpauschbetrag and Brazil's monthly
   * share exemption are allowances too, but they cap the gain that goes untaxed,
   * not the saving that can go in, so proposing "save 1,000" against one would be
   * a fabrication. Only a pack that says so offers a Goal candidate.
   */
  wrapper?: boolean;
  /**
   * The same allowance for a couple assessed jointly, where the pack names one.
   * Absent on an allowance that does not double, in which case `amount` is the
   * figure whatever the assessment.
   */
  jointAmount?: number;
  note: string;
};

/** A question a jurisdiction needs answered before it can estimate a rate. */
export type TaxField =
  | {
      key: string; type: "money"; label: string; help?: string;
      /** Overrides the jurisdiction's currency for this input. */
      currency?: string;
      optional?: boolean;
    }
  | {
      key: string; type: "choice"; label: string; help?: string;
      options: Array<{ value: string; label: string }>;
      optional?: boolean;
    }
  | { key: string; type: "boolean"; label: string; help?: string; optional?: boolean };

export type TaxAnswers = Record<string, string | number | boolean | undefined>;

/** The estimate, with its workings, so a surprising number can be checked. */
export type MarginalEstimate = {
  /** Percent on the next unit of income, surcharges included. */
  rate: number;
  /** Readable breakdown, e.g. "42.0% income tax" + "2.31% church tax". */
  breakdown: string[];
  /** What the estimate ignores. Always populated — never an empty promise. */
  caveats: string[];
};

/* ---------------------------------------------------------------------------
   The property half of a pack.

   SILENCE IS ABOUT FIGURES, NEVER ABOUT STRUCTURE. Buying costs a transfer duty
   nearly everywhere, and a lender's charge has to be registered wherever there
   is a lender. Those shapes — and whether each is capitalised or expensed — are
   core, in lib/property/kinds, so a reader in a country nobody has researched
   still gets a working form with recognisable lines.

   What a pack adds is LOCAL: the native name, the rate, the regions that price
   differently, and the words that identify the cost in a bank description. The
   holding period is declared here too but READ FROM THE READER'S RESIDENCE pack,
   whatever country the property is in (spec #43, ADR-0036). Only the local facts
   fall silent when absent, and that absence is
   deliberate — a guessed transfer-duty rate is worse than an empty field the
   reader fills in from their own completion statement.
--------------------------------------------------------------------------- */

/** A region with its own transfer-duty rate — a Bundesland, a state, a município. */
export type PropertyRegion = {
  code: string;
  name: string;
  /** Transfer duty as a percentage of the price. */
  transferTaxPct: number;
};

/**
 * A cost that buying here normally incurs.
 *
 * REFINES A CORE KIND, NEVER INVENTS ONE. The kinds and — critically — whether
 * each is capitalised or expensed live in lib/property/kinds, because that
 * distinction does not vary by country: registering a lender's charge buys no
 * asset in any legal system. A pack supplies the local name, the rate and the
 * words to recognise it by.
 */
export type PropertyCostTemplate = {
  /** A key from `COST_KINDS` in lib/property/kinds. The pack refines, never invents. */
  kind: string;
  /** Local name, replacing the neutral one. "Grunderwerbsteuer", "ITBI". */
  localName: string;
  /** Percentage of the price, where it is a flat one. */
  ratePct?: number;
  /** True when the rate comes from `regions` instead. */
  byRegion?: boolean;
  /** Typical range, where it genuinely varies. Never presented as a rate. */
  typicalPctRange?: [number, number];
  /**
   * Words that identify this cost in a bank description, lower-cased.
   *
   * LOCAL, WHICH IS WHY THEY LIVE HERE. "Grunderwerbsteuer" in a payee is the
   * statutory name and not a guess; "transfer tax" would match nothing in a
   * German bank export. A country without a pack gets no detection, which is
   * silence working correctly rather than a gap.
   */
  patterns?: string[];
  /**
   * Words that identify this cost ONLY beside one of the property's own loans,
   * named by its reference's digits or its lender. For a word too common alone:
   * "Zinsen" is a loan's interest in "Darl.-Leistung 123 Zinsen" and an
   * overdraft's in "Sollzinsen".
   */
  loanPatterns?: string[];
  /** Words that veto a match: a debit that also repays principal, or a loan's payout, is not this cost alone. */
  excludes?: string[];
  /**
   * The cost belongs to a loan, so a charge naming ANOTHER property's loan (and
   * none of this one's) is that property's and is never proposed here.
   */
  boundToLoan?: boolean;
  /**
   * Paid over the property's life, not at purchase, though its kind is not a
   * running one: loan interest is a financing cost. Recognised in a bank export
   * and never offered as a purchase cost, so it carries no rate or range.
   */
  recurring?: boolean;
  note: string;
};

/** A date after which a sale is treated differently. */
export type HoldingPeriod = {
  years: number;
  label: string;
  localName?: string;
  /**
   * Which date starts the clock.
   *
   * Almost always the binding contract rather than completion or handover, and
   * on an off-plan purchase those can be years apart. Storing the wrong one is
   * the most common way this is got wrong.
   */
  from: "contract" | "completion" | "handover";
  note: string;
};

/**
 * The point after which disposing of a COIN lot is treated differently.
 *
 * SEPARATE FROM `HoldingPeriod` ABOVE, WHICH IS PROPERTY'S. That one carries
 * `from: "contract" | "completion" | "handover"` because an off-plan purchase
 * has three candidate dates years apart, and picking the wrong one is the usual
 * way it is got wrong. A lot has exactly one date — the acquisition — so the
 * field would be a choice with one option, and offering it would invite a
 * second answer to a settled question.
 *
 * CRYPTO-SPECIFIC ON PURPOSE, NOT AN ASSET-CLASS MAP. Germany's rule is the
 * clearest reason: a private disposal of crypto after a year is outside income
 * tax, and securities have no such period at all — they are taxed regardless of
 * how long they were held. A single "holding period for this jurisdiction"
 * would therefore be wrong for one of the two, and generalising it means
 * researching every asset class in every pack. This app has researched crypto,
 * so this is what it claims.
 *
 * ABSENT MEANS THIS APP HAS NO RULE FOR THAT JURISDICTION, which is emphatically
 * NOT the same as "that jurisdiction has no rule" — and an earlier draft of this
 * comment claimed the stronger thing and was wrong. Portugal is the counter-
 * example: art. 10.º(19) CIRS excludes a crypto gain where the asset was held
 * 365 days or more, and it is absent here for a different reason — 365 DAYS IS
 * NOT A CALENDAR ANNIVERSARY, so `years` cannot express it faithfully, and a
 * rule stated a day or two out is the kind of quiet wrongness this app exists to
 * avoid. Naming the gap is better than half-modelling it.
 *
 * Britain and Brazil have no holding-period rule for crypto at all. The screen
 * cannot tell any of these apart and must not try: silence is the only honest
 * output for "no rule known here".
 */
export type CryptoHoldingPeriod = {
  years: number;
  label: string;
  /** Native name, so the reader can search their own paperwork for it. */
  localName?: string;
  /** The statute, so a surprising claim can be checked against a source. */
  authority: string;
  note: string;
};

export type PropertyPack = {
  /** Empty means one national rate, carried on the templates. */
  regions: PropertyRegion[];
  costs: PropertyCostTemplate[];
  /** Absent where there is no such rule, which is itself worth knowing. */
  holdingPeriod?: HoldingPeriod;
  /** Prose for the model. Guidance on what to look for, never a computation. */
  brief: string;
  reviewedYear: number;
};

export type Jurisdiction = {
  /** ISO 3166-1 alpha-2, or "XX" for the neutral fallback. */
  code: string;
  name: string;
  currency: string;
  locale: string;
  /**
   * Prose handed to the model. Written as guidance about what to LOOK FOR,
   * never as a computation to perform, and dated so staleness is visible.
   */
  brief: string;
  allowances: Allowance[];
  /**
   * Whether the answers say the reader is assessed jointly with a spouse: true,
   * false, or undefined when they do not say. Undefined is a fact to report, not
   * a reason to assume either side. Absent where no allowance depends on it.
   */
  jointlyAssessed?: (answers: TaxAnswers) => boolean | undefined;
  /** Year the figures and brackets here were last checked. */
  reviewedYear: number;

  /**
   * When a coin lot stops being a short-term holding here.
   *
   * Optional, and carried by two of the six packs. A rule guessed at is worse
   * than an absent one, because the reader would read a date as settled — see
   * the note on the type for what each absence actually means.
   */
  cryptoHoldingPeriod?: CryptoHoldingPeriod;

  /** Questions this jurisdiction needs. Empty means "nothing to ask". */
  fields: TaxField[];
  /**
   * Estimate the marginal rate from those answers.
   *
   * Returns null when the answers are too incomplete to say anything. That is
   * the correct output in that case, and far better than a confident zero.
   */
  marginal?(answers: TaxAnswers): MarginalEstimate | null;

  /**
   * What buying property here involves.
   *
   * Optional, and absent means the property screens work without local
   * scaffolding rather than guessing at it.
   */
  property?: PropertyPack;

  /* --- #46 --- */
  /**
   * The official forms this jurisdiction's Tax pack fills, and how.
   *
   * Optional, and absent on every pack but one: a country with no forms here
   * has no Tax pack and says so (ADR-0036), never borrowing another's.
   */
  forms?: FormsPack;
  /* --- end #46 --- */

  /* --- #158 --- */
  /**
   * Population figures a reader's own can be set beside: Wrapped's population line.
   *
   * Optional, and absent on every pack that has no sourced, dated figure. A
   * plausible national average with no source is exactly the number this app
   * must not show; an absent field shows no line at all.
   */
  benchmarks?: Benchmarks;
  /* --- end #158 --- */
};

/* --- #158 --- */
/** A published population figure, with where and when it was published, so it can be checked. */
export type Benchmark = {
  /** A percentage, as the source states it (one decimal where it gives one). */
  value: number;
  /** The period it measures, such as "2025". */
  period: string;
  /** Who published it, as a reader would search for it: "Destatis". */
  source: string;
  /** The page that states the figure. */
  url: string;
  /** When that page published or last revised it, ISO date. */
  published: string;
  /** What it divides by what, in a sentence, because it is rarely what Khipu measures. */
  measures: string;
};

export type Benchmarks = {
  /** The national household saving rate. */
  householdSavingRate?: Benchmark;
};
/* --- end #158 --- */

/* ===========================================================================
   --- #46 THE FORMS HALF OF A PACK (Tax pack, ADR-0036) ---

   What a jurisdiction declares so Khipu can prepare a Tax pack for a reader
   resident there: the official forms, their numbered Form lines per Tax year,
   the rule that turns facts into each line's Form input, and the few dated
   facts those rules rest on.

   THE SHAPE IS CHOSEN SO A NEW LINE IS DATA, NOT CODE ELSEWHERE. The Tax
   service and the views read only what is declared here: a later slice adds a
   `FormLine` (with its `rule`), its numbers in `lineMaps`, and the documents its
   `kind` rests on, and nothing in `src/services/tax.ts` or the views changes.
   A rule that needs a fact Khipu does not gather yet asks for it through
   `TaxFacts`, which is the one other place a slice extends.

   THREE THINGS ARE DELIBERATELY ABSENT: the tax due, an allowance netted
   against a total, and any choice the law leaves to the reader. ADR-0036 says
   why for each; where the law offers a choice, each option is its own line and
   none is picked.
=========================================================================== */

/** Which reading of a Tax year a form is filled on. Each is a route, so a closed list. */
export type FormReading = "investments" | "property" | "employment";

/** One official form the pack declares. */
export type TaxForm = {
  /** Stable key, in URLs and in stored ticks: "KAP", "KAP-INV". */
  key: string;
  /** The form's own name, untranslated, because the filing tool uses it: "Anlage KAP". */
  name: string;
  /** What it is for, in plain words: "Capital income". */
  plain: string;
  reading: FormReading;
  /**
   * Filed once per subject of this kind (Anlage V: one per Property), rather
   * than once per Tax year. Absent is the ordinary form, filed once.
   *
   * A DECLARATION, NOT A LOOP IN A RULE. The service finds the reader's
   * subjects (`TaxFacts.subjects`), runs the form's rules once per subject with
   * `TaxFacts.subject` set, and keeps each instance's lines, ticks, overrides,
   * documents and Filed figures apart, so one property withheld never
   * withholds another's lines and a tick on one flat's interest is not a tick
   * on the other's. Before this, Anlage V summed every letting into one line
   * and asked the reader to split it back by hand.
   */
  per?: FormSubjectKind;
};

/** What a form can be filed once per. A closed list: each kind needs the service to find its subjects. */
export type FormSubjectKind = "property" | "work-expense";

/** One subject a per-subject form is filed for. `id` is the subject's own id, as text. */
export type FormSubject = { kind: FormSubjectKind; id: string; name: string };

/**
 * The figure a rule prepares for one Form line, or why it prepared none.
 *
 * THREE ANSWERS AND NOT TWO. `absent` is "nothing to declare here" (no rented
 * property, no crypto), and the line is left off the pack rather than shown as
 * a gap; `withheld` is a line that applies and cannot be filled, with the
 * condition that would fill it. Conflating them would either list Anlage V for a
 * reader who owns nothing or hide a gap in the data behind silence.
 */
export type FormInput =
  | {
    kind: "known";
    /** In the pack's currency, as the form asks for it. */
    value: number;
    /** How it was worked out, one step per entry, in words a reader can check. */
    workings: string[];
    /** What it was summed from, so a surprising figure leads somewhere. */
    sources: Array<{ label: string; amount: number }>;
    /**
     * The statutes and rulings the workings rest on, beyond the line's own
     * authority. Kept out of the workings so each note says one thing in plain
     * words; the screen lists them under Authority.
     */
    authorities?: string[];
    /* --- #47 --- */
    needs?: FormNeed[];
    /* --- end #47 --- */
    /* --- #60 --- */
    documentSubjects?: FormSubject[];
    /* --- end #60 --- */
  }
  | {
    kind: "withheld";
    /**
     * Why, as data: one entry per thing that stops the figure, each naming the
     * condition and not the absence. Never empty. The screen, the CSV and the API
     * all read these through `lib/tax/causes.ts`, so a pack writes causes and
     * never the sentence a reader sees.
     */
    causes: WithheldCause[];
    /* --- #47 --- */
    needs?: FormNeed[];
    /* --- end #47 --- */
    /* --- #60 --- */
    /** See `known.documentSubjects`: a line still withheld lists its receipts too. */
    documentSubjects?: FormSubject[];
    /* --- end #60 --- */
  }
  | { kind: "absent" };

/* --- WITHHELD CAUSES ----------------------------------------------------------
   A WITHHELD LINE SAYS WHY AS A LIST, NOT A SENTENCE. It was one string per line,
   each rule joining its problems with semicolons, and on real data a line read
   "A; B; C; and 14 more" followed by the same paragraph again as the fix: one
   cause per security, seventeen clauses for one thing to do.

   So a rule hands back each cause with what it is about and what fills it, and
   `lib/tax/causes.ts` collapses the causes that share a fix into one entry ("17
   securities: no confirmed type", one action). Generic: every pack writes this
   shape, and the drawer renders it without knowing a country. */

/** What one cause is about, so causes about many things of a kind can be counted and named. */
export type CauseSubject = {
  kind: "account" | "security" | "loan" | "property" | "payment" | "coin" | "year" | "purchase";
  /** The thing's own id, as text; null when there is none (a payment with no security on record). */
  id: string | null;
  name: string;
};

/**
 * What fills a cause, when the reader can act on it. `label` is the action in
 * the imperative ("Enter the land share on the property"); causes with the same
 * fix are one task and are shown once.
 */
export type CauseFix =
  /** Answer a question the line carries as a need (`FormNeed`): the drawer or the reading draws its editor. */
  | { kind: "need"; need: FormNeed["kind"]; label: string }
  /** Type the figure from a document, as the reader's own (a Line override). */
  | { kind: "override"; label: string }
  /** Change something elsewhere in Khipu. */
  | { kind: "link"; href: string; label: string }
  /** Something only the reader can do outside Khipu, said plainly. */
  | { kind: "text"; label: string };

export type WithheldCause = {
  about: CauseSubject | null;
  /** One short sentence, ending in a full stop, that names its subject. Shown when the cause stands alone. */
  text: string;
  /**
   * The headline when several causes share it, without a subject: "No confirmed
   * type". Causes are grouped by their fix, else by this, else by their text.
   */
  group?: string;
  fix?: CauseFix;
};
/* --- end withheld causes --- */

/* --- #47 ---------------------------------------------------------------------
   WHAT A LINE ASKS OF THE READER, as data the line's drawer turns into editors.
   A known line carries the Ownership shares it applied, so each is shown and
   changeable where it was used; a withheld one carries the Tax classifications
   that would fill it. Generic: #48 adds a Property's share as another kind. */
export type FormNeed =
  | {
    kind: "ownership-share";
    accountId: string;
    account: string;
    share: number;
    basis: "READER" | "JOINT_DEFAULT" | "WHOLE";
    authority: string | null;
  }
  | {
    kind: "tax-classification";
    securityId: string;
    name: string;
    isin: string | null;
    /** A proposal awaiting the reader, and whose it is; null when none. */
    proposal: TaxProposal | null;
    /** The values the reader picks from: the pack's, carried so the editor needs no second read. */
    choices: ClassificationValue[];
  }
  /**
   * Charges the property's pack recognised in the reader's transactions and
   * nobody has claimed, offered as Costs of one kind (`lib/property/detect.ts`).
   * A proposal: the line counts them only once the reader confirms, which records
   * each through the property Service's own accept Operation.
   */
  | {
    kind: "cost-proposals";
    propertyId: number;
    /** The Cost kind confirming records them as: "loan-interest". */
    costKind: string;
    /** What confirming records them as, in words: "loan interest". */
    label: string;
    /** In the pack's currency, each at its own date. */
    proposals: Array<{ key: string; date: string; amount: number; description: string }>;
    total: number;
    currency: string;
  };

/**
 * A Tax classification proposed and not yet confirmed. `from` says whose: a
 * model's, with the document it cited, or the Source's asset class read through
 * the pack's own map (`FormsPack.classificationFromAssetClass`). Either counts
 * for nothing until the reader saves it (ADR-0031).
 */
export type TaxProposal = { value: string; citation: string | null; from: "MODEL" | "SOURCE" };

/** One value a jurisdiction's Tax classification can take, with its plain label. */
export type ClassificationValue = { value: string; label: string; fund: boolean };
/* --- end #47 --- */

/**
 * The facts a rule may ask for, for one person and one Tax year.
 *
 * A PORT, AND THE SEAM A LATER SLICE EXTENDS. Rules are pure over what this
 * hands them; the Tax service builds it from the reader's scope. A rule needing
 * the year's dividends adds a method here and its implementation in `taxFacts`
 * (`src/services/tax.ts`), never a query inside the rule, so the arithmetic
 * stays testable as facts in, Form inputs out.
 */
export interface TaxFacts {
  /** The Tax year, and its first and last day, `YYYY-MM-DD`. */
  year: number;
  from: string;
  to: string;
  /** The pack's currency: every Form input is in it. */
  currency: string;
  /**
   * The subject a per-subject form's rules are run for (`TaxForm.per`), or null
   * for an ordinary form. A rule of a per-subject form reads only this subject.
   */
  subject: FormSubject | null;
  /** The reader's subjects of a kind, in a stable order: each gets its own instance of a per-subject form. */
  subjects(kind: FormSubjectKind): Promise<FormSubject[]>;
  /* --- #48 --- */
  /** The country the pack was built under (the year's residence), ISO 3166-1 alpha-2. */
  residence: string;
  /**
   * The reader's properties as the Tax year sees them, read ONCE per pack and
   * shared by every property line: a cost read per line would be a loop of
   * queries inside `getTaxYears`, which builds every year's pack.
   */
  properties(): Promise<PropertyTaxFact[]>;
  /* --- end #48 --- */
  /* --- #60 --- */
  /**
   * The reader's confirmed Work expenses bought on or before the Tax year's last
   * day, each in the pack's currency. LAZY AND SHARED, like `properties`: a pack
   * with no work-item line never reads them, and every line of the reading shares
   * one read. Every year BEFORE this one is included on purpose: an item bought
   * in 2023 and spread over five years has a slice in 2025.
   */
  workExpenses(): Promise<WorkExpenseFact[]>;
  /* --- end #60 --- */
  /* --- #47 --- */
  /**
   * The reader's investments, across their whole history, for the pack's
   * country. LAZY AND SHARED ACROSS YEARS: a ledger is built from every trade
   * ever made, so a pack with no investment lines never pays for it and the
   * list of Tax years builds it once, not once per year.
   */
  investments(): Promise<InvestmentFacts>;
  /* --- end #47 --- */
}

/* --- #60 --- */
/**
 * One confirmed Work expense, as a Tax year's rules read it: plain data in the
 * pack's currency. The service converts the Transaction at its OWN date and records
 * a gap instead of passing an unconverted figure (`fxGap`), so no rule adds two
 * currencies. Only what the reader said and what the bank recorded is here; the
 * deduction is the rules' arithmetic and is never stored.
 */
export type WorkExpenseFact = {
  transactionId: number;
  /** The Transaction's description, which names the item on the screen and in the workings. */
  name: string;
  /** The purchase date, `YYYY-MM-DD`: its year picks the limit, its month the pro rata, its date the VAT rate. */
  date: string;
  /** What was paid, as a positive amount in the pack's currency; 0 when `fxGap` is set. */
  amount: number;
  /** A fraction in (0, 1], the reader's own: there is no default. */
  workShare: number;
  /** A key of the pack's closed list; null when none was recorded. */
  itemKind: string | null;
  /** The reader's override of the pack's useful life, in whole years; null when the pack decides. */
  usefulLifeYears: number | null;
  /** Set when the amount had no exchange rate on its date: every figure from this item is then withheld. */
  fxGap: string | null;
};
/* --- end #60 --- */

/* --- #48 --- */
/**
 * One property, as a Tax year's rules read it. Plain data in the pack's
 * currency: the service converts each amount at its own date and records a gap
 * instead of passing an unconverted figure, so no rule can add two currencies.
 */
export type PropertyTaxFact = {
  id: number;
  name: string;
  /** Where the building is. Null means unknown, which the geography rules treat as a third state. */
  countryCode: string | null;
  /** investment | home | mixed. */
  use: string;
  /** The reader's part, a fraction 0..1. */
  ownershipShare: number;
  contractDate: string | null;
  completionDate: string | null;
  /** When possession passed, which is when depreciation starts and rent could first be charged. */
  handoverDate: string | null;
  soldDate: string | null;
  landSharePct: number | null;
  landShareSource: string | null;
  /** Purchase price, null when none was recorded. */
  purchasePrice: number | null;
  /** Acquisition-purpose costs paid up to the end of the year, which are capitalised into the cost base. */
  acquisitionCosts: number;
  /** Costs paid inside the year, each with its Cost kind, which decides what it is. */
  paidCosts: Array<{ kind: string; label: string; amount: number; paidOn: string }>;
  /** Interest: what the reader claimed as paid, beside what the Loans' schedules say. */
  interest: {
    claimed: Array<{ amount: number; paidOn: string; linked: boolean }>;
    /** Null when the property has no Loan; a reason when it has one and no schedule can say. */
    schedule: { amount: number; loans: string[] } | { withheld: string } | null;
    /**
     * Interest debits the pack recognised in the year's transactions that are not
     * yet Costs of any property: a proposal, never counted until confirmed.
     */
    found: Array<{ key: string; amount: number; paidOn: string; description: string }>;
  };
  /** Set when an amount had no exchange rate on its date: every figure from this property is then withheld. */
  fxGap: string | null;
};
/* --- end #48 --- */

/* --- #47 THE INVESTMENT FACTS ------------------------------------------------
   Jurisdiction-neutral: what Khipu holds, in the pack's currency, converted at
   each row's own date. What a country does with it is its rules'. */

/** One account, as the forms need it: whose it is, and what its Source says about tax. */
export type TaxAccountFacts = {
  id: string;
  name: string;
  /** The adapter id, or null for an account the reader typed in. */
  source: string | null;
  sourceName: string | null;
  /** What the Source declared (`lib/sources/types.ts` § TaxAtSource); null when it has not said. */
  taxAtSource: import("../sources/types").TaxAtSource | null;
  share: { share: number; basis: "READER" | "JOINT_DEFAULT" | "WHOLE"; authority: string | null };
};

export type TaxSecurityFacts = {
  id: string;
  name: string;
  isin: string | null;
  /** What the Source set at import (`securities.asset_class`). */
  assetClass: string | null;
  /** A coin, by its asset class (`isCoin`), so it is matched on the crypto ledger and never as a share. */
  coin: boolean;
  /** Confirmed only: a Source's, the reader's, or a model's the reader confirmed. */
  classification: { value: string; provenance: "SOURCE" | "READER" | "MODEL" } | null;
  /** A proposal awaiting the reader: a model's, or the Source's asset class through the pack's map. */
  proposal: TaxProposal | null;
};

/** One Reward: coins that arrived for nothing paid, income at their value on the day they arrived. */
export type TaxRewardFacts = {
  accountId: string;
  securityId: string;
  date: string;
  quantity: number;
  /** In the pack's currency at its own date; null when it could not be stated, with `gap` saying why. */
  value: number | null;
  gap?: string;
};

/** One payment and the Tax at source taken from it, in the pack's currency. */
export type TaxPaymentFacts = {
  accountId: string;
  date: string;
  kind: "dividend" | "interest";
  securityId: string | null;
  description: string;
  /** The payment row as booked, converted at its date; null when it could not be. Signed: a reversal is negative. */
  amount: number | null;
  /** Tax at source linked to it, as positive amounts taken (a refund is negative). */
  taxes: Array<{ amount: number | null; country: string | null }>;
};

export type InvestmentFacts = {
  accounts: Map<string, TaxAccountFacts>;
  securities: Map<string, TaxSecurityFacts>;
  payments: TaxPaymentFacts[];
  /** Tax rows whose payment could not be found: named by the lines they affect, never attached elsewhere. */
  strayTaxes: Array<{ accountId: string; date: string; description: string }>;
  /** The pack's own lots, under its declared matching for securities; null when it declares none. */
  ledger: import("./ledger").TaxLedger | null;
  /* --- #49 --- */
  /** The same, for coins (`TaxSecurityFacts.coin`), under the pack's declared crypto matching; null when it declares none. */
  cryptoLedger: import("./ledger").TaxLedger | null;
  /** Coins that arrived as a Reward (`lib/rewards.ts`), every year, valued at receipt. */
  rewards: TaxRewardFacts[];
  /* --- end #49 --- */
  /**
   * The first and last close of a calendar year, each converted at its own date
   * into the pack's currency; null for a close that is missing or unconvertible.
   */
  yearCloses(securityId: string, year: number): Promise<{
    first: { date: string; price: number } | null;
    last: { date: string; price: number } | null;
  }>;
};
/* --- end #47 --- */

/** Where a rule applies, when the statute draws the line by geography. */
export type GeographicCondition = "EU_EEA" | "NON_EU_EEA";

/** How one Form line's input is derived from facts. */
export type FormRule = {
  /** The legal section, so a figure traces to the rule that produced it: "§20 Abs. 1 Nr. 1 EStG". */
  authority: string;
  /** Absent means the rule applies wherever the fact arose. */
  where?: GeographicCondition;
  /**
   * The figure depends on the year having ended (a 31 December price), so in
   * the open year the line is withheld rather than guessed early. The service
   * applies this, so no rule has to remember it.
   */
  needsYearEnd?: boolean;
  derive(facts: TaxFacts): FormInput | Promise<FormInput>;
};

/**
 * One Form line, independent of the year's numbering.
 *
 * THE NUMBER AND OFFICIAL LABEL ARE NOT HERE: they move between years, so they
 * live in `FormsPack.lineMaps` keyed by year. A year with no map shows the
 * figure without a number rather than under last year's (ADR-0036).
 */
export type FormLine = {
  /** Stable across years, in URLs and in stored ticks: "kap-foreign-dividends". */
  key: string;
  /** `TaxForm.key`. */
  form: string;
  /** What the line holds, in plain words. */
  plain: string;
  /** One sentence for a reader who finds the term hard. */
  explanation: string;
  /** Which documents back it: a key of `FormsPack.documents`. */
  kind: string;
  rule: FormRule;
  /**
   * The form takes whole units here, and which way a figure rounds: "down" for
   * an income, "up" for a cost or a loss entered as a positive amount, so the
   * rounding always favours the filer (`FormsPack.rounding` cites the rule).
   * Absent: the form takes cents, and the figure is shown and copied with them.
   */
  rounding?: "down" | "up";
  /* --- #43 certificate lines --- */
  /**
   * The form's figure is what the reader copies from this document, a
   * `TaxDocument.key` among the line's own (`FormsPack.documents[kind]`), and the
   * rule's figure is only a cross-check. Absent: Khipu's figure is the form's.
   *
   * FOR A LINE THE ISSUER ALREADY STATES. A German bank's Tax certificate states
   * Zeile 7 by definition, and the reader holds it; Khipu's own sum of the same
   * ledger waits on every earlier year's loss pot, every payment that names no
   * security and every unclassified fund, so on real data it rarely fills. Made
   * the copied figure, the line asks for one number the reader has, and the sum
   * still earns its place by checking it (`lib/tax/pack.ts`, `CrossCheck`).
   */
  figureFrom?: string;
  /* --- end #43 certificate lines --- */
};

/** Where a line sits on one year's form. */
export type LinePlacement = {
  /** The printed line number ("Zeile"). */
  line: number;
  /** The form's own wording, untranslated. */
  official: string;
};

/** The order lots leave a holding in, and how far one queue reaches. */
export type DisposalMatching = {
  order: "FIFO" | "POOL" | "AVERAGE";
  /** One queue per account, or one across every account the person holds. */
  scope: "ACCOUNT" | "PERSON";
  authority: string;
};

/** A statutory rate that changes by year, with where it comes from. */
export type DatedRate = {
  /** Which rate: "basiszins". */
  key: string;
  year: number;
  /** As a percentage. */
  pct: number;
  authority: string;
};

/* --- #49 --- */
/** A statutory money limit that changes by year, with where it comes from. */
export type DatedLimit = {
  key: string;
  year: number;
  /** In the pack's currency. */
  amount: number;
  authority: string;
};
/* --- end #49 --- */

/* --- #56 --- */
/**
 * A statutory or administrative rule a pack takes as a parameter, with the source it
 * was read on and the day it was read. `unverified` means it could NOT be confirmed
 * against a primary source: it carries no `value`, and arithmetic that needs it
 * withholds with the reason (never a figure from memory).
 */
export type SourcedRule = {
  key: string;
  status: "verified" | "unverified";
  /** Absent exactly when `status` is `unverified`. */
  value?: string | number | boolean | string[];
  /** The first Tax year it applies, where the source dates it. */
  effectiveFrom?: string;
  authority: string;
  /** The page it was read on. */
  url: string;
  /** ISO date the source was read. */
  checked: string;
  note: string;
};
/* --- end #56 --- */

/* --- #60 --- */
/** One entry of a pack's closed list of work item kinds. */
export type WorkItemKind = {
  key: string;
  label: string;
  /** An example or two, for the picker. */
  hint: string;
  /**
   * The useful life in whole years the pack VERIFIED for this kind; null when none was,
   * so an item of it above the limit is withheld until the reader gives a life.
   */
  usefulLifeYears: number | null;
  /** The kind's goods can carry a reduced VAT rate, so a price in the VAT band cannot be judged on the standard rate. */
  reducedVat?: boolean;
};
/* --- end #60 --- */

/* --- #62 --- */
/**
 * What a model is told when it proposes Work expenses, declared by the pack (ADR-0037): the
 * template's text with `{{named}}` variables, filled from facts only. The variables the run
 * supplies are `country`, `taxYear`, `currency`, `limit`, `itemKinds`, `formLines` and
 * `occupation` for `prefix`, and `batch` for `tail`.
 */
export type WorkExpensePrompt = {
  /** Sections of the stable prefix, most stable first. */
  prefix: string[];
  /** The per-call tail. */
  tail: string;
  /** The `DatedLimit.key` that names the low-value limit, for the `limit` fact. */
  limitKey: string;
  /** The `FormLine.kind` of the lines a proposal may name. */
  lineKind: string;
};
/* --- end #62 --- */

/** A document a line rests on, for the checklist. */
export type TaxDocument = {
  /**
   * One copy per subject of this kind, among those the line's figure names
   * (`FormInput.documentSubjects`): a Work expense's receipt is the purchase's own,
   * so two purchases are two receipts to gather. Absent: one document for the line.
   */
  per?: FormSubjectKind;
  /** Stable key, in stored ticks. */
  key: string;
  label: string;
  /** Why it is on the list, in one line. */
  why: string;
};

export type FormsPack = {
  forms: TaxForm[];
  /** Where the rule for whole-unit lines (`FormLine.rounding`) comes from, cited in each rounded line's workings. */
  rounding?: { authority: string };
  /** Every line the pack can prepare, in form order. */
  lines: FormLine[];
  /** Per Tax year, per line key, where it sits. A year absent here has no numbers. */
  lineMaps: Record<number, Record<string, LinePlacement>>;
  /** Per asset kind. An absent kind means the pack prepares no disposals of it. */
  matching: Partial<Record<"security" | "crypto", DisposalMatching>>;
  rates: DatedRate[];
  /** Per line `kind`, the documents it rests on. */
  documents: Record<string, TaxDocument[]>;
  /**
   * The share of a joint account's income one holder declares by default, as a
   * fraction: the default the law presumes, shown where it is applied and
   * changeable there, never a question asked up front (ADR-0036).
   */
  jointAccountShare: { share: number; authority: string };
  /** Year the declarations here were last checked. */
  reviewedYear: number;
  /* --- #49 --- */
  /** Dated money limits a statute sets (an exemption limit), by year; a year absent has none declared. */
  limits?: DatedLimit[];
  /* --- end #49 --- */
  /* --- #56 --- */
  /** The rules behind a Work expense, each cited and dated; see `germany/work-expenses.ts`. */
  workExpenseRules?: SourcedRule[];
  /* --- end #56 --- */
  /* --- #60 --- */
  /**
   * The closed list of item kinds a Work expense can be, with each kind's useful life
   * where one is verified. Absent means the pack has no employment reading.
   */
  workItemKinds?: WorkItemKind[];
  /* --- end #60 --- */
  /* --- #62 --- */
  /** The prompt a model proposes Work expenses from. Absent means a model proposes none for this country. */
  workExpensePrompt?: WorkExpensePrompt;
  /* --- end #62 --- */
  /* --- #47 --- */
  /**
   * The values this jurisdiction's Tax classification takes, in the order a
   * reader picks from. Absent means the pack classifies nothing, and the
   * classification Operations refuse.
   */
  classifications?: ClassificationValue[];
  /**
   * What each of those values means, as prose a model reads before proposing one
   * (`researchClassifications`). The pack's, because the statute is the pack's:
   * the model task knows no country. Required in practice wherever
   * `classifications` is declared, and a pack without one has no proposals.
   */
  classificationBrief?: string;
  /**
   * What a Source's asset class (`securities.asset_class`) PROPOSES, as one of
   * `classifications`. The pack's, because what a broker's "equity-etf" means for
   * tax is the statute's: in Germany an equity fund is one whose terms hold more
   * than half in equities, which a label does not prove. So a mapped class is a
   * proposal the reader saves in one press, never a classification, and a class
   * absent here proposes nothing.
   */
  classificationFromAssetClass?: Record<string, string>;
  /* --- end #47 --- */
  /* --- #50 --- */
  /** Dated things worth doing before a date, on `/insights`. Absent means none are declared. */
  yearEnd?: YearEndRule[];
  /* --- end #50 --- */
};

/* --- #50 YEAR-END FINDINGS ----------------------------------------------------
   WHAT A JURISDICTION SAYS IS WORTH DOING BEFORE A DATE, as pure rules over
   facts: facts in, dated findings out. They surface as `domain: "tax"` findings
   on `/insights` (ADR-0006: an observation belongs there), never on a Tax page,
   and never state a liability or a refund (ADR-0036).

   A FINDING IS DATED AND GONE AFTER ITS DATE, and the engine
   (`lib/tax/year-end.ts`) enforces both so no rule has to: it runs a rule only
   inside its window and drops any finding whose last day has passed. A rule that
   forgot the second would leave "request it by 15 December" on the page in
   January, which is a wrong statement and not merely a stale one.

   AN ANNUAL VALUE IS NOT ON THE TYPE. Nothing a year-end rule can establish from
   the data is money on the table: whether a certificate or a split saves
   anything depends on the filer's whole return, which Khipu does not hold. A
   rule that one day can name a computable figure adds it here deliberately. */

/** One lot of a coin still held, as the findings read it. */
export type YearEndCryptoLot = { securityId: string; name: string; acquired: string; quantity: number };

export interface YearEndFacts {
  /** Today, as the server read it once. No rule reads a clock. */
  asOf: string;
  /** The Tax year `asOf` falls in, which is the open year. */
  year: number;
  residence: string;
  /** The pack's currency. */
  currency: string;
  /** The allowance the pack declares under `key`, when it states an amount; null otherwise. */
  allowance(key: string): { label: string; localName?: string; amount: number } | null;
  /** The jurisdiction's crypto holding period, when the app has researched one. */
  cryptoHolding: CryptoHoldingPeriod | null;
  /** The reader's investments; LAZY, so a rule outside its window never pays for the ledger. */
  investments(): Promise<InvestmentFacts>;
  /** Coin lots still held; LAZY for the same reason. */
  cryptoLots(): Promise<YearEndCryptoLot[]>;
}

export type YearEndFinding = {
  /** Stable while the finding stands, so a dismissal or a diff can follow it. */
  id: string;
  title: string;
  /** What is true and why it matters; no liability, no refund. */
  detail: string;
  action?: string;
  severity: "critical" | "high" | "medium" | "low";
  /** The figures it rests on, so any claim can be checked. */
  basedOn: string[];
  /** The date it is about, `YYYY-MM-DD`; defaults to the rule's `due` in this year. */
  date?: string;
  /** The last day it is shown, inclusive; defaults to `date`. */
  until?: string;
};

export type YearEndRule = {
  key: string;
  /** The legal section, so a finding traces to the rule that produced it. */
  authority: string;
  /**
   * The month and day (`MM-DD`) of this year the rule is about, when it has one
   * fixed date. It bounds the window the engine runs the rule in, and is the
   * default date of its findings. A rule whose dates come from the data (a lot's
   * anniversary) has none and is bounded by `horizonDays` alone.
   */
  due?: string;
  /** How many days before a finding's last day it starts to show. */
  horizonDays: number;
  derive(facts: YearEndFacts): Promise<YearEndFinding[]>;
};
/* --- end #50 --- */

/* --- end #46 --- */
