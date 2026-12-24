/* ---------------------------------------------------------------------------
   The limits on values a reader (or a token, or a model) sets, in one place.

   WHY THESE EXIST. A number written once is read on every later page load, and
   several loops in this codebase walk one step per unit of it: a vesting period
   builds one tranche per interval, a loan builds one row per month, a Goal's
   monthly pace walks the calendar to its date. With no bound, one small write
   made every later read run for seconds to minutes (or throw) on the one Node
   event loop every user of the instance shares — and the stored value kept
   breaking the page until somebody found and edited it.

   EACH NUMBER IS CHOSEN TO BE ONE A REAL HOUSEHOLD NEVER MEETS, and says where it
   came from, so a later reader can tell a deliberate ceiling from a guess. They are
   enforced in the Service layer (the last decision point every caller passes
   through), never only in a form; the loops that consume stored values also stop
   at the same number, so a row written before the bound existed reads as "no
   schedule" instead of being walked.

   THIS MODULE IMPORTS NOTHING, so a pure `lib/` file, a Service and a client
   component can all take a constant from it.
--------------------------------------------------------------------------- */

/** A loan term, in months: fifty years. The longest mortgages sold anywhere are forty. */
export const MAX_LOAN_TERM_MONTHS = 600;

/** A vesting period, in months: fifty years. Plans run four years; a founder's may reach ten. */
export const MAX_VESTING_MONTHS = 600;

/** The earliest and latest year a Goal's target date may name. Nobody plans past 2200 or from before 1900. */
export const MIN_PLAN_YEAR = 1900;
export const MAX_PLAN_YEAR = 2200;

/** Is a `YYYY-MM-DD` string's year one a plan may name? Shape only; callers check it is a real date. */
export const inPlanYears = (iso: string): boolean => {
  const y = Number(iso.slice(0, 4));
  return y >= MIN_PLAN_YEAR && y <= MAX_PLAN_YEAR;
};

/**
 * The earliest tax year Khipu will build a pack for. The same floor
 * `work-expenses.ts` already applies to its own years.
 */
export const MIN_TAX_YEAR = 1900;

/** Parts one transaction may be split into. The REST schema's `maxItems` for the same list. */
export const MAX_SPLIT_PARTS = 50;

/** A transaction's description or counterparty. `TransactionCreate` in `api/openapi.yaml` caps both at this. */
export const DESCRIPTION_MAX_CHARS = 500;

/** A free-text note on a transaction, split part or tax document. `TransactionCreate.note` in `api/openapi.yaml`. */
export const NOTE_MAX_CHARS = 2_000;

/**
 * A manual subscription's cancellation URL. The OpenAPI schema's `maxLength` for
 * `cancel_url`: the practical ceiling for a URL that still works in a browser.
 */
export const URL_MAX_CHARS = 2_000;

/**
 * Statements one reader may hold staged at once. A Staged Import lives an hour
 * and a household stages one file at a time, perhaps a handful when moving banks;
 * ten at the 10 MB file ceiling is 100 MB, a bound on what one user can park.
 */
export const MAX_STAGED_IMPORTS = 10;
