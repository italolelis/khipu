/* ---------------------------------------------------------------------------
   The port.

   Everything that can put data into this app implements `SourceAdapter`. The
   importer, the settings UI and the credential store all speak only to this
   interface — no bank-specific code exists outside an adapter. Adding an
   institution means writing one file and registering it; nothing else changes.

   Three transport kinds are supported because that is what the real world
   offers, and the difference is genuine:

     api  — credentials, incremental fetch, no file handling
     csv  — a file the user exports; structured, stable, cheap to parse
     pdf  — last resort; brittle, layout-dependent, only when nothing else exists

   An adapter declares its capabilities rather than the caller guessing, so the
   UI can render honestly (a source that cannot do holdings should not offer to).
--------------------------------------------------------------------------- */

import type { AccountKind } from "@/lib/schema";

export type SourceKind = "api" | "csv" | "pdf";

export type Capabilities = {
  accounts: boolean;
  transactions: boolean;
  /**
   * WHETHER THIS SOURCE STATES A BALANCE, AND IF NOT, WHETHER ITS ROWS IMPLY ONE.
   *
   * A boolean, and the two things `false` conflated left an account holding
   * a cash balance reporting nothing — `db/queries.ts` reads a missing snapshot
   * as `0`, so it was absent from net worth and looked like an empty account.
   *
   *   "reports"         the source states a balance. What comes back IS the
   *                     figure, and it is what a reader can reconcile against, so
   *                     nothing is ever computed beside it.
   *   "derives"         the export carries no balance column, but its rows are a
   *                     complete ledger of one cash pot — so the balance is their
   *                     sum. Trade Republic's Transaction Export is this, and so
   *                     is a card statement.
   *   false             there is no cash here to sum. A custody export lists
   *                     coins and no money.
   *
   * `false | "reports" | "derives"` AND NOT `boolean | …`, which the first version
   * was. Leaving `true` in kept a second, undistinguished spelling of "reports":
   * every adapter was migrated, so it was already dead, and the compiler would
   * still have accepted a new adapter written `balances: true` — never forcing its
   * author to make the one decision this field exists for. Narrowing costs nothing
   * and turns that omission into a type error.
   *
   * THE SAME THREE-WAY SHAPE AS `holdings` BELOW, deliberately, and for the same
   * reason: this is a statement about what the EXPORT means, not a decision about
   * what to do with it. `lib/balances.ts` decides that, and refuses in three more
   * places than this type can express — a credit card opens on a purchase rather
   * than a deposit, a source needs exactly one cash account to attribute a figure
   * to, and a stored history that starts mid-life sums to the movement over a
   * window rather than to a balance.
   */
  balances: false | "reports" | "derives";
  /**
   * WHERE THE POSITIONS COME FROM, WHICH IS NOT THE SAME QUESTION AS WHETHER
   * THERE ARE ANY. This was a boolean, and the two kinds it conflated
   * silently discarded most of a real portfolio.
   *
   *   "reports"  the source states its current positions. What comes back IS
   *              the truth as of now, so replacing the stored set wholesale is
   *              right — anything missing has genuinely gone.
   *   "derives"  the adapter reconstructs positions from whatever rows it was
   *              handed. What comes back is the truth about THAT FILE, which
   *              for a CSV means whatever date range the user happened to
   *              export. Replacing the stored set wholesale then redefines the
   *              depot as "the last two months", silently, and reports success.
   *
   * A short export over a long history was found in testing to have cut the
   * depot down to the handful of positions that export happened to mention.
   * The importer now rebuilds a derived source from stored history instead of
   * from the file, so a partial export can only ever add.
   */
  holdings: false | "reports" | "derives";
  /** Can fetch only what changed since a date, rather than everything. */
  incremental: boolean;
  /* --- #47 --- */
  /**
   * What this Source says about Tax at source. ABSENT MEANS IT HAS NOT SAID, and
   * a Tax pack withholds every line that needs the fact rather than assume
   * either reading: "no tax row" from a Source that never reports tax is not
   * "no tax was taken".
   */
  taxAtSource?: TaxAtSource;
  /* --- end #47 --- */
  /* --- #157 --- */
  /**
   * WHETHER THIS SOURCE CAN SAY WHERE A PAYMENT WAS MADE (`RawTransaction.country`).
   * `"records"`: it states the country of a payment made at a place, so a payment
   * of its with no country was not made at one. ABSENT MEANS IT CANNOT, and a count
   * of countries over its rows is only a floor: the Wrapped travel card says "at
   * least" for as long as such a Source is in the year. Declared here, not read off
   * the rows, because a Source that never records a country and one whose reader
   * stayed home look the same in the table.
   */
  countries?: "records";
  /**
   * WHETHER THIS SOURCE CAN SAY WHAT A FOREIGN PAYMENT CHARGED
   * (`RawTransaction.originalAmount`/`originalCurrency`). Absent means it cannot,
   * and a payment it made in another currency reads as one in the account's own,
   * so a count of currencies over its rows is only a floor.
   */
  originalAmounts?: "records";
  /* --- end #157 --- */
};

/* --- #47 ---------------------------------------------------------------------
   WHAT A SOURCE'S EXPORT MEANS FOR TAX, declared where only the adapter knows it
   (the same move as `balances` and `holdings` above). A Tax pack reads these
   three facts and nothing else about the Source; it never guesses them from the
   rows. ADR-0036: a missing input is withheld, never inferred. */
export type TaxAtSource = {
  /**
   * `"gross"`: a payment is written at its gross, and the tax taken from it as
   * Tax at source rows beside it (`RawTransaction.taxOf`) that sum with it to the
   * cash received. A payment with no such row had none taken.
   * `"net"`: payments arrive as the cash received and nothing says what was
   * taken, so the gross and the tax are both unknown.
   */
  payments: "gross" | "net";
  /**
   * The residences whose tax this Source deducts itself, as a domestic paying
   * agent: `["DE"]` for a German bank. Its income then reached the reader taxed
   * at home and is on its own Tax certificate; a Source that deducts for nobody
   * is, for that reader, a foreign one. `from` is the first day it did so, for a
   * Source that became a paying agent partway through its life: before it, the
   * same rows are a foreign broker's and the reader declares them.
   */
  deductsFor: Array<{ country: string; from?: string }>;
  /**
   * `"itemised"`: each tax is its own row, so foreign tax can be told from tax
   * at home. `"lump"`: one figure per payment that the Source does not break
   * down, which is not split by Khipu unless the Source makes clear what it holds.
   */
  breakdown: "itemised" | "lump";
};
/* --- end #47 --- */

/**
 * Roughly what pulling the FULL history costs.
 *
 * Declared by the adapter rather than guessed by the UI, because the reason
 * differs per source and only the adapter knows it: bunq filters server-side
 * and a deep pull is barely slower than a shallow one, while Trading 212 caps
 * dividend history at six requests a minute and cannot filter at all, so the
 * same button is seconds in one place and minutes in another. A control that
 * silently hangs for four minutes is worse than no control.
 */
export type BackfillCost = {
  speed: "quick" | "slow";
  /** Shown before a long run starts. Say why, not just that it is slow. */
  note?: string;
};

/** A field the settings UI renders when configuring this source. */
export type CredentialField = {
  key: string;
  label: string;
  /** `secret` is write-only: never rendered back, only a masked fingerprint. */
  type: "secret" | "text";
  placeholder?: string;
  help?: string;
  required: boolean;
  /** The values it takes, where there is a fixed set. The first is what leaving it empty means. */
  options?: readonly string[];
};

/* ------------------------- what adapters return -------------------------- */

export type RawAccount = {
  /** Stable identifier at the source. Namespaced by the adapter into an app id. */
  externalId: string;
  name: string;
  /**
   * THE SCHEMA'S LIST, not a copy of it. This union was written out here and
   * drifted: it allowed `credit`, which the zod enum did not, so an adapter
   * could declare a kind no account was allowed to have and nothing complained.
   */
  kind: AccountKind;
  currency: string;
  balance?: number;
  /**
   * WHEN `balance` WAS TRUE, as YYYY-MM-DD. Absent means now.
   *
   * The importer stamped every imported balance with today's date, which is right
   * for an API adapter — it asked the bank a moment ago — and wrong for a
   * Statement, whose figure is the balance at the END OF THE WINDOW THE READER
   * CHOSE. Import July's export in August and a month-old figure enters the read
   * model indistinguishable from a fresh one.
   *
   * Nothing else needed building: the `balances` table is keyed
   * `(accountId, date)`, `lib/accounts.ts` already selects `balanceAsOf`, and
   * `AccountsTable` already prints it under the figure. The date simply had
   * nowhere to travel.
   */
  balanceAsOf?: string;
  /** IBAN or similar, used to detect transfers between the user's own accounts. */
  iban?: string | null;
  /* --- #47 --- */
  /** The Source says more than one person holds this account. Only ever from the Source's own word. */
  joint?: boolean;
  /* --- end #47 --- */
};

export type RawTransaction = {
  externalId: string;
  accountExternalId: string;
  /** YYYY-MM-DD */
  date: string;
  /** Signed. Negative is money out. */
  amount: number;
  currency: string;
  description: string;
  counterparty?: string | null;
  counterpartyIban?: string | null;
  /**
   * The adapter KNOWS this is a movement between the user's own accounts.
   *
   * Until now "internal" was inferred two ways: a counterparty IBAN the user
   * owns, or a rule the user wrote. Neither reaches a credit-card settlement —
   * "ZAHLUNG/ÜBERWEISUNG ERHALTEN" carries no IBAN, and leaving it to a rule
   * means the same money counts as income on the card and as spending on the
   * current account until somebody notices. An adapter that can tell the
   * difference structurally should say so rather than hope.
   *
   * Only ever set it to `true` for something that genuinely is a transfer.
   * A false positive silently erases real spending.
   */
  isInternal?: boolean;
  /**
   * Securities detail, for trades only. Supplying these turns a transaction
   * into something a return calculation can use: without a signed quantity the
   * historical position size is unknowable, and every performance figure
   * collapses to a backtest of today's holdings.
   */
  securityIsin?: string;
  /** Signed: positive on a buy, negative on a sell. */
  quantity?: number;
  pricePerShare?: number;
  /**
   * What KIND of share movement this is, where the adapter knows. Leave it
   * unset rather than guess: unset is read as unknown, and unknown keeps the
   * conservative reading (`db/schema.ts` § movement). Never infer it from the
   * amount or the price — those are how a feed fills its columns, not what
   * happened.
   */
  movement?: "trade" | "transfer";
  /* --- #47 --- */
  /**
   * THIS ROW IS TAX AT SOURCE: the `externalId` of the payment it was taken
   * from, in the same account. Signed negative, like any money out, so the
   * payment and its tax rows sum to the cash received (GLOSSARY § Tax at source).
   */
  taxOf?: string;
  /** The country that levied it, and ONLY when the Source states it. Never inferred. */
  taxCountry?: string;
  /** The Security a dividend or distribution was paid on, when the Source names it. */
  paidOnIsin?: string;
  /* --- end #47 --- */
  /* --- #150 WHERE THE PAYMENT WAS MADE, AS THE SOURCE STATES IT --- */
  /**
   * The ISO 3166-1 alpha-2 country the Source states the payment was made in,
   * upper case. ONLY WHEN THE SOURCE STATES IT: never inferred from a merchant's
   * name, a currency or an IBAN, and unset means "not stated", never "home".
   */
  country?: string;
  /* --- end #150 --- */
  /* --- #151 WHAT A FOREIGN PAYMENT ACTUALLY CHARGED, AS THE SOURCE STATES IT --- */
  /**
   * The figure in the currency the payment was made in, when that is not the
   * row's `currency`. SIGNED AS `amount` IS, whatever sign the Source wrote it
   * with: N26 writes it unsigned, and a positive figure beside a payment out
   * would read as money arriving. Both or neither: an adapter that has one
   * without the other states neither. Never computed from a rate, and never
   * set to a copy of `amount` on a domestic row.
   */
  originalAmount?: number;
  /** ISO 4217, upper case, and never the row's own `currency`. */
  originalCurrency?: string;
  /* --- end #151 --- */
};

export type RawHolding = {
  accountExternalId?: string;
  name: string;
  isin?: string;
  /** Cost base, by convention — see `marketValue`. */
  value: number;
  shares?: number;
  costBasis?: number;
  /**
   * Current market value, and only when the source genuinely knows it. Most
   * broker exports carry no prices, so this stays undefined and the app says
   * so rather than passing cost off as value. An API that returns live prices
   * fills it, and performance analysis becomes available for that source.
   */
  marketValue?: number;
  /** YYYY-MM-DD the market value was observed. */
  marketValueAsOf?: string;
  /**
   * The broker's own ticker, verbatim. Not a price symbol — a hint towards one.
   * It usually encodes the exchange, which an ISIN does not.
   */
  symbolHint?: string;
  assetClass?: string;
};

export type FetchResult = {
  accounts: RawAccount[];
  transactions: RawTransaction[];
  holdings: RawHolding[];
  /** Anything the user should know: skipped rows, ambiguous values, caveats. */
  warnings: string[];
  /**
   * `holdings` is the COMPLETE current set, even when it is empty.
   *
   * The importer skips replacing holdings when none arrive, and for a file
   * that is right: most statements carry no positions at all, and reading an
   * empty one as "everything has been sold" would wipe the depot. For an API
   * that has just been asked what is held, an empty answer IS that statement —
   * without a way to say so, selling the last coin left it in net worth for
   * ever. Set it only after the source has actually answered; a failed call
   * must throw rather than return an empty list with this set.
   */
  holdingsComplete?: boolean;
};

export type TestResult =
  | { ok: true; detail: string }
  | { ok: false; error: string };

export type Credentials = Record<string, string>;

/**
 * THE ONE CREDENTIAL KEY AN ADAPTER'S OWN STATE LIVES UNDER, and the form never writes it.
 *
 * Some APIs hand back state worth keeping beside the key: bunq's installation, device and session, whose
 * registration is rate-limited. It is kept in the connection's encrypted secret, so it is sealed with the
 * key it belongs to, scoped to the one reader who owns it, and deleted when the connection is (a file
 * beside the database was none of those). `connectSource` copies only the DECLARED `credentialFields`
 * from the form, so a reader cannot plant a value here; only an adapter, through `SessionSink`, writes it.
 */
export const SESSION_KEY = "_session";

/** Where an adapter puts its session state back. Absent when nothing stored could receive it (a script's env key). */
export type SessionSink = { save(state: string): Promise<void> };

/* ------------------------------ the port --------------------------------- */

/** A file format a Statement can be uploaded in. */
export type StatementFormat = "csv" | "ofx" | "pdf";

type AdapterBase = {
  id: string;
  name: string;
  /** Institution type, for grouping in the UI. */
  category: "bank" | "broker" | "card" | "pension";
  capabilities: Capabilities;
  /** Shown in settings so the user knows what they are signing up for. */
  description: string;
  /** How to obtain credentials or the export file. Rendered as help text. */
  setupHint: string;
  /** What a full-history pull costs. Absent means quick. */
  backfill?: BackfillCost;
  /** A blank file to fill in, for a format Khipu defines itself. A static asset under `public/`. */
  template?: { href: string; fileName: string; label: string };

  /**
   * Would this adapter have flagged the STORED row internal from its own structure?
   * Answered from what a stored row keeps — its description and counterparty, not the
   * statement it came from — so it is an under-count by design: a fact the row does not
   * keep (a counterparty IBAN, a vendor's detail type) cannot be asked. Used only by the
   * upgrade rebuild of rows that predate `internal_reason` (ADR-0026), which attributes
   * what it can prove to `adapter` and leaves the rest to be re-flagged by the next import.
   */
  flagsInternal?(row: { description: string; counterparty: string | null }): boolean;
};

/** An adapter that reads the institution itself, with stored credentials. */
export type ApiSourceAdapter = AdapterBase & {
  kind: "api";
  credentialFields?: CredentialField[];
  test?(creds: Credentials, session?: SessionSink): Promise<TestResult>;
  fetch?(creds: Credentials, opts: { since?: string }, session?: SessionSink): Promise<FetchResult>;
  detect?: never;
  parse?: never;
};

/**
 * An adapter that reads a file the user supplies. `country` and `formats` are
 * required so that a new adapter cannot compile without saying what an import
 * screen offers (#196).
 */
export type FileSourceAdapter = AdapterBase & {
  kind: "csv" | "pdf";
  /**
   * ISO 3166-1 alpha-2: the country of the institution, or, where it exports
   * differently per country, the one whose export is read. `null` is a statement
   * that there is none (Khipu's own template), never "not filled in".
   */
  country: string | null;
  /** Every format `parse` reads. The upload controls' accept list is built from it. */
  formats: readonly [StatementFormat, ...StatementFormat[]];
  /** Cheap check so an upload can be routed without asking the user. */
  detect?(fileName: string, head: string): boolean;
  parse(content: Buffer, fileName: string): Promise<FetchResult>;
  credentialFields?: never;
  test?: never;
  fetch?: never;
};

export type SourceAdapter = ApiSourceAdapter | FileSourceAdapter;

/** Adapters that can run unattended, given stored credentials. */
export function isApiAdapter(
  a: SourceAdapter,
): a is ApiSourceAdapter & Required<Pick<ApiSourceAdapter, "credentialFields" | "test" | "fetch">> {
  return a.kind === "api" && !!a.fetch && !!a.test && !!a.credentialFields;
}

/** Adapters that consume a file the user supplies. */
export function isFileAdapter(a: SourceAdapter): a is FileSourceAdapter {
  return a.kind === "csv" || a.kind === "pdf";
}
