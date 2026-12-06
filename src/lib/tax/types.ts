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
};
