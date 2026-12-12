import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import type * as sqlite from "@/db/schema";
import type * as postgres from "@/db/schema.pg";
import type {
  Account,
  NewAccount,
  NewTransaction,
  NewUser,
  Transaction,
  User,
  /* khipu-private#146 — the import and price rows. See the block below the transactions. */
  Holding,
  NewBalance,
  NewHolding,
  NewImport,
  Security,
  SecurityLabel,
  SecurityOverride,
  StoredConnection,
  StoredImport,
  /* -- khipu-private#144 ---------------------------------------------------------------- */
  Loan,
  LoanEvent,
  NewLoan,
  NewLoanEvent,
  NewProperty,
  NewPropertyCost,
  NewPropertyInstalment,
  NewPropertyValuation,
  Property,
  PropertyCost,
  PropertyInstalment,
  PropertyValuation,
  /* ------------------------------------------------------------------------ */
} from "@/domain/store";
/* --- khipu-private#145 --- */
import type {
  NewEmployer,
  NewFinancingEvent,
  NewGrant,
  NewLiquidation,
  NewRule,
  NewTranche,
  StoredEmployer,
  StoredFinancingEvent,
  StoredGrant,
  StoredLiquidation,
  StoredRule,
  StoredTranche,
} from "@/domain/store";
/* --- end khipu-private#145 --- */
/* --- wip/147-subs --- */
import type { NewSubscription, StoredSubscription } from "@/domain/store";
/* --- end wip/147-subs --- */

/* ---------------------------------------------------------------------------
   NO MAPPING LAYER, PROVED BY THE COMPILER RATHER THAN BY A TEST RUN.

   The acceptance criterion is that "adapters return rows that structurally
   satisfy the interfaces, with no mapping layer", and ADR-0004 says why that
   holds at all: "both adapters generate the same logical schema and float
   columns arrive as numbers from both". That is a claim about two 1991-line
   schema files and twenty-two columns per row, and it is not a claim anybody
   can keep true by reading.

   IT IS ASSERTED AT COMPILE TIME BECAUSE THAT IS WHERE IT CAN BE TOTAL. A
   runtime check sees the columns a fixture happened to populate; the assertions
   below see every column, in both directions, on both dialects. `npx tsc
   --noEmit` is therefore the thing that runs them — a `.test.ts` file is where
   they live because that is where a reader looks for the proof of a criterion,
   and because the runtime test at the bottom is what keeps this file from being
   silently excluded from the typecheck.

   AND BOTH DIRECTIONS MATTER, FOR DIFFERENT REASONS.

   ROW ASSIGNABLE TO DOMAIN TYPE is the criterion itself: an adapter hands its
   row straight back, so the row has to be a valid `Account`. This is the
   direction that catches `count(*)` arriving as a string, a `bigint` timestamp,
   a `numeric` money column, or an `integer` where the other dialect has a
   `boolean`.

   DOMAIN TYPE ASSIGNABLE TO ROW is what catches the port going stale. Without
   it, a column added to both schemas and forgotten here leaves the port
   describing a narrower row than either adapter returns — which typechecks
   perfectly, and means the new column is invisible to every caller while
   looking present in the database. `schema-parity.ts` catches a column added to
   one schema and not the other; nothing but this catches one added to both and
   not to the port.

   THE INSERT SIDE IS CHECKED TOO, AND IT IS THE LOOSER OF THE TWO. `NewAccount`
   has to be something both adapters can pass to their builder, so it is checked
   as assignable to each insert model and NOT the reverse — an insert model
   carries every optional column and the port deliberately exposes a subset,
   which is the whole difference between a repository and a table.

   AND `Partial<…>` MAKES THAT CHECK WEAKER THAN IT LOOKS, which is worth
   naming rather than leaving for a reader to discover. Wrapping the insert
   model in `Partial` is what lets the port expose a subset of the columns — but
   it also means a field on `New…` that matches NO column at all is still
   assignable, because every property of `Partial<T>` is optional and an excess
   property check does not apply through a generic constraint. So these six
   aliases catch a field whose TYPE disagrees with its column and not a field
   that is not a column. `row-marshalling.test.ts` closes that at runtime: it
   asserts the returned row has exactly the declared fields and no others, so a
   `New…` field that writes nowhere shows up as a column that never arrives.
--------------------------------------------------------------------------- */

/**
 * `Wider` accepts every `Narrow`, or this does not compile.
 *
 * A TYPE ALIAS AND NOT A FUNCTION, so it costs nothing at runtime and cannot be
 * tree-shaken away. The constraint does the work: `Narrow extends Wider` is the
 * assertion, and naming the result `Narrow` is what makes the alias usable.
 */
type Satisfies<Wider, Narrow extends Wider> = Narrow;

/* -- users ----------------------------------------------------------------- */

type _UserFromSqlite = Satisfies<User, InferSelectModel<typeof sqlite.users>>;
type _UserFromPostgres = Satisfies<User, InferSelectModel<typeof postgres.users>>;
type _SqliteUserFromPort = Satisfies<InferSelectModel<typeof sqlite.users>, User>;
type _PostgresUserFromPort = Satisfies<InferSelectModel<typeof postgres.users>, User>;

type _NewUserIntoSqlite = Satisfies<Partial<InferInsertModel<typeof sqlite.users>>, NewUser>;
type _NewUserIntoPostgres = Satisfies<Partial<InferInsertModel<typeof postgres.users>>, NewUser>;

/* -- accounts -------------------------------------------------------------- */

type _AccountFromSqlite = Satisfies<Account, InferSelectModel<typeof sqlite.accounts>>;
type _AccountFromPostgres = Satisfies<Account, InferSelectModel<typeof postgres.accounts>>;
type _SqliteAccountFromPort = Satisfies<InferSelectModel<typeof sqlite.accounts>, Account>;
type _PostgresAccountFromPort = Satisfies<InferSelectModel<typeof postgres.accounts>, Account>;

type _NewAccountIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.accounts>>, NewAccount>;
type _NewAccountIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.accounts>>, NewAccount>;

/* -- transactions ---------------------------------------------------------- */

type _TransactionFromSqlite =
  Satisfies<Transaction, InferSelectModel<typeof sqlite.transactions>>;
type _TransactionFromPostgres =
  Satisfies<Transaction, InferSelectModel<typeof postgres.transactions>>;
type _SqliteTransactionFromPort =
  Satisfies<InferSelectModel<typeof sqlite.transactions>, Transaction>;
type _PostgresTransactionFromPort =
  Satisfies<InferSelectModel<typeof postgres.transactions>, Transaction>;

type _NewTransactionIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.transactions>>, NewTransaction>;
type _NewTransactionIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.transactions>>, NewTransaction>;

/* ===================== khipu-private#146 — IMPORT AND PRICE ROWS ======================
   SEVEN MORE ROWS, AND TWO OF THEM ARE WHY THIS FILE IS WORTH EXTENDING RATHER
   THAN TRUSTED TO REVIEW. `holdings` carries seven `real`/`double precision`
   columns and a nullable `account_id`; `connections` carries four integer
   timestamps and the encrypted secret. Both are rows the port hands straight
   back with no mapping layer, so a `numeric` in one schema and a `real` in the
   other would arrive as a string from one adapter and a number from the other —
   and for a holding that is a market value, which is to say a figure on a
   screen.

   `security_overrides` HAS NO SURROGATE KEY, which is the one shape here that
   differs from every row above: its primary key is `(user_id, security_id)`.
   The forward direction is what catches a schema that grew an `id` on one side.
========================================================================= */

/* -- connections ----------------------------------------------------------- */

type _StoredConnectionFromSqlite =
  Satisfies<StoredConnection, InferSelectModel<typeof sqlite.connections>>;
type _StoredConnectionFromPostgres =
  Satisfies<StoredConnection, InferSelectModel<typeof postgres.connections>>;
type _SqliteStoredConnectionFromPort =
  Satisfies<InferSelectModel<typeof sqlite.connections>, StoredConnection>;
type _PostgresStoredConnectionFromPort =
  Satisfies<InferSelectModel<typeof postgres.connections>, StoredConnection>;

/* -- holdings -------------------------------------------------------------- */

type _HoldingFromSqlite = Satisfies<Holding, InferSelectModel<typeof sqlite.holdings>>;
type _HoldingFromPostgres = Satisfies<Holding, InferSelectModel<typeof postgres.holdings>>;
type _SqliteHoldingFromPort = Satisfies<InferSelectModel<typeof sqlite.holdings>, Holding>;
type _PostgresHoldingFromPort = Satisfies<InferSelectModel<typeof postgres.holdings>, Holding>;

type _NewHoldingIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.holdings>>, NewHolding>;
type _NewHoldingIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.holdings>>, NewHolding>;

/* -- balances -------------------------------------------------------------- */

type _NewBalanceIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.balances>>, NewBalance>;
type _NewBalanceIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.balances>>, NewBalance>;

/* -- imports --------------------------------------------------------------- */

type _StoredImportFromSqlite =
  Satisfies<StoredImport, InferSelectModel<typeof sqlite.imports>>;
type _StoredImportFromPostgres =
  Satisfies<StoredImport, InferSelectModel<typeof postgres.imports>>;
type _SqliteStoredImportFromPort =
  Satisfies<InferSelectModel<typeof sqlite.imports>, StoredImport>;
type _PostgresStoredImportFromPort =
  Satisfies<InferSelectModel<typeof postgres.imports>, StoredImport>;

type _NewImportIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.imports>>, NewImport>;
type _NewImportIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.imports>>, NewImport>;

/* -- rules ----------------------------------------------------------------- */

type _RuleFromSqlite = Satisfies<StoredRule, InferSelectModel<typeof sqlite.rules>>;
type _RuleFromPostgres = Satisfies<StoredRule, InferSelectModel<typeof postgres.rules>>;
type _SqliteRuleFromPort = Satisfies<InferSelectModel<typeof sqlite.rules>, StoredRule>;
type _PostgresRuleFromPort = Satisfies<InferSelectModel<typeof postgres.rules>, StoredRule>;

/* -- securities ------------------------------------------------------------ */

type _SecurityFromSqlite = Satisfies<Security, InferSelectModel<typeof sqlite.securities>>;
type _SecurityFromPostgres = Satisfies<Security, InferSelectModel<typeof postgres.securities>>;
type _SqliteSecurityFromPort = Satisfies<InferSelectModel<typeof sqlite.securities>, Security>;
type _PostgresSecurityFromPort = Satisfies<InferSelectModel<typeof postgres.securities>, Security>;

/* -- security overrides ---------------------------------------------------- */

type _SecurityOverrideFromSqlite =
  Satisfies<SecurityOverride, InferSelectModel<typeof sqlite.securityOverrides>>;
type _SecurityOverrideFromPostgres =
  Satisfies<SecurityOverride, InferSelectModel<typeof postgres.securityOverrides>>;
type _SqliteSecurityOverrideFromPort =
  Satisfies<InferSelectModel<typeof sqlite.securityOverrides>, SecurityOverride>;
type _PostgresSecurityOverrideFromPort =
  Satisfies<InferSelectModel<typeof postgres.securityOverrides>, SecurityOverride>;

/* -- security labels (ADR-0041): keyed like the overrides, on (user, security) -- */

type _SecurityLabelFromSqlite =
  Satisfies<SecurityLabel, InferSelectModel<typeof sqlite.securityLabels>>;
type _SecurityLabelFromPostgres =
  Satisfies<SecurityLabel, InferSelectModel<typeof postgres.securityLabels>>;
type _SqliteSecurityLabelFromPort =
  Satisfies<InferSelectModel<typeof sqlite.securityLabels>, SecurityLabel>;
type _PostgresSecurityLabelFromPort =
  Satisfies<InferSelectModel<typeof postgres.securityLabels>, SecurityLabel>;

/* -- khipu-private#145: equity, rules and budgets --------------------------------------- */

/* FIVE EQUITY TABLES AND ONE RULE TABLE, and the forward direction is the one
   that matters most here: every one of them carries a float or a flag that the
   two dialects declare differently. `units`, `strike`, `hurdle`, `amount`,
   `gross` and `valuation` are `real` against `double precision`; `watch_news`
   and `marks_internal` are `integer(…, { mode: "boolean" })` against a real
   `boolean`; and `created_at` is an integer of seconds in both, which ADR-0004
   refused to make a `timestamptz` because every reader does arithmetic on it.
   `budgets` has no row type on the port and therefore nothing to assert — see
   `src/domain/budgets.ts` on why it has three writes and no read. */

type _EmployerFromSqlite = Satisfies<StoredEmployer, InferSelectModel<typeof sqlite.employers>>;
type _EmployerFromPostgres =
  Satisfies<StoredEmployer, InferSelectModel<typeof postgres.employers>>;
type _SqliteEmployerFromPort =
  Satisfies<InferSelectModel<typeof sqlite.employers>, StoredEmployer>;
type _PostgresEmployerFromPort =
  Satisfies<InferSelectModel<typeof postgres.employers>, StoredEmployer>;

type _NewEmployerIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.employers>>, NewEmployer>;
type _NewEmployerIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.employers>>, NewEmployer>;

type _GrantFromSqlite = Satisfies<StoredGrant, InferSelectModel<typeof sqlite.grants>>;
type _GrantFromPostgres = Satisfies<StoredGrant, InferSelectModel<typeof postgres.grants>>;
type _SqliteGrantFromPort = Satisfies<InferSelectModel<typeof sqlite.grants>, StoredGrant>;
type _PostgresGrantFromPort = Satisfies<InferSelectModel<typeof postgres.grants>, StoredGrant>;

type _NewGrantIntoSqlite = Satisfies<Partial<InferInsertModel<typeof sqlite.grants>>, NewGrant>;
type _NewGrantIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.grants>>, NewGrant>;

type _LiquidationFromSqlite =
  Satisfies<StoredLiquidation, InferSelectModel<typeof sqlite.liquidations>>;
type _LiquidationFromPostgres =
  Satisfies<StoredLiquidation, InferSelectModel<typeof postgres.liquidations>>;
type _SqliteLiquidationFromPort =
  Satisfies<InferSelectModel<typeof sqlite.liquidations>, StoredLiquidation>;
type _PostgresLiquidationFromPort =
  Satisfies<InferSelectModel<typeof postgres.liquidations>, StoredLiquidation>;

type _NewLiquidationIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.liquidations>>, NewLiquidation>;
type _NewLiquidationIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.liquidations>>, NewLiquidation>;

type _TrancheFromSqlite = Satisfies<StoredTranche, InferSelectModel<typeof sqlite.tranches>>;
type _TrancheFromPostgres = Satisfies<StoredTranche, InferSelectModel<typeof postgres.tranches>>;
type _SqliteTrancheFromPort = Satisfies<InferSelectModel<typeof sqlite.tranches>, StoredTranche>;
type _PostgresTrancheFromPort =
  Satisfies<InferSelectModel<typeof postgres.tranches>, StoredTranche>;

type _NewTrancheIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.tranches>>, NewTranche>;
type _NewTrancheIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.tranches>>, NewTranche>;

type _FinancingEventFromSqlite =
  Satisfies<StoredFinancingEvent, InferSelectModel<typeof sqlite.financingEvents>>;
type _FinancingEventFromPostgres =
  Satisfies<StoredFinancingEvent, InferSelectModel<typeof postgres.financingEvents>>;
type _SqliteFinancingEventFromPort =
  Satisfies<InferSelectModel<typeof sqlite.financingEvents>, StoredFinancingEvent>;
type _PostgresFinancingEventFromPort =
  Satisfies<InferSelectModel<typeof postgres.financingEvents>, StoredFinancingEvent>;

type _NewFinancingEventIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.financingEvents>>, NewFinancingEvent>;
type _NewFinancingEventIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.financingEvents>>, NewFinancingEvent>;


type _NewRuleIntoSqlite = Satisfies<Partial<InferInsertModel<typeof sqlite.rules>>, NewRule>;
type _NewRuleIntoPostgres = Satisfies<Partial<InferInsertModel<typeof postgres.rules>>, NewRule>;

/* --- wip/147-subs: subscriptions -------------------------------------------
   ONE TABLE, AND THE FORWARD DIRECTION IS WHERE THE DIALECTS ACTUALLY DIFFER:
   `amount`, `trial_amount` and `annual_price` are `real` against
   `double precision`, and `cancel_at_term_only` is `integer(…, { mode:
   "boolean" })` against a real `boolean`. */
type _SubscriptionFromSqlite =
  Satisfies<StoredSubscription, InferSelectModel<typeof sqlite.subscriptions>>;
type _SubscriptionFromPostgres =
  Satisfies<StoredSubscription, InferSelectModel<typeof postgres.subscriptions>>;
type _SqliteSubscriptionFromPort =
  Satisfies<InferSelectModel<typeof sqlite.subscriptions>, StoredSubscription>;
type _PostgresSubscriptionFromPort =
  Satisfies<InferSelectModel<typeof postgres.subscriptions>, StoredSubscription>;

type _NewSubscriptionIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.subscriptions>>, NewSubscription>;
type _NewSubscriptionIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.subscriptions>>, NewSubscription>;
/* --- end wip/147-subs ------------------------------------------------------ */

/* -- khipu-private#144: property, and the debt against it ------------------------------- */

/* SIX TABLES AT ONCE, WHICH IS WHY THEY ARE WORTH THE LINES. The forward
   direction is already proven for every read the adapters perform — a method
   declared `Promise<Property[]>` returning `db.select().from(properties)` does
   not compile unless the inferred row satisfies the port — so it is the REVERSE
   direction that these buy: a column added to both schemas and forgotten in
   `src/domain/property.ts` leaves the port describing a narrower row than either
   adapter returns, which typechecks perfectly and makes the new column
   invisible to every caller while looking present in the database. Six tables
   is where that stops being a hypothetical. */

type _PropertyFromSqlite = Satisfies<Property, InferSelectModel<typeof sqlite.properties>>;
type _PropertyFromPostgres = Satisfies<Property, InferSelectModel<typeof postgres.properties>>;
type _SqlitePropertyFromPort = Satisfies<InferSelectModel<typeof sqlite.properties>, Property>;
type _PostgresPropertyFromPort = Satisfies<InferSelectModel<typeof postgres.properties>, Property>;

type _NewPropertyIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.properties>>, NewProperty>;
type _NewPropertyIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.properties>>, NewProperty>;

type _PropertyCostFromSqlite =
  Satisfies<PropertyCost, InferSelectModel<typeof sqlite.propertyCosts>>;
type _PropertyCostFromPostgres =
  Satisfies<PropertyCost, InferSelectModel<typeof postgres.propertyCosts>>;
type _SqlitePropertyCostFromPort =
  Satisfies<InferSelectModel<typeof sqlite.propertyCosts>, PropertyCost>;
type _PostgresPropertyCostFromPort =
  Satisfies<InferSelectModel<typeof postgres.propertyCosts>, PropertyCost>;

type _NewPropertyCostIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.propertyCosts>>, NewPropertyCost>;
type _NewPropertyCostIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.propertyCosts>>, NewPropertyCost>;

type _PropertyInstalmentFromSqlite =
  Satisfies<PropertyInstalment, InferSelectModel<typeof sqlite.propertyInstalments>>;
type _PropertyInstalmentFromPostgres =
  Satisfies<PropertyInstalment, InferSelectModel<typeof postgres.propertyInstalments>>;
type _SqlitePropertyInstalmentFromPort =
  Satisfies<InferSelectModel<typeof sqlite.propertyInstalments>, PropertyInstalment>;
type _PostgresPropertyInstalmentFromPort =
  Satisfies<InferSelectModel<typeof postgres.propertyInstalments>, PropertyInstalment>;

type _NewPropertyInstalmentIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.propertyInstalments>>, NewPropertyInstalment>;
type _NewPropertyInstalmentIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.propertyInstalments>>, NewPropertyInstalment>;

type _PropertyValuationFromSqlite =
  Satisfies<PropertyValuation, InferSelectModel<typeof sqlite.propertyValuations>>;
type _PropertyValuationFromPostgres =
  Satisfies<PropertyValuation, InferSelectModel<typeof postgres.propertyValuations>>;
type _SqlitePropertyValuationFromPort =
  Satisfies<InferSelectModel<typeof sqlite.propertyValuations>, PropertyValuation>;
type _PostgresPropertyValuationFromPort =
  Satisfies<InferSelectModel<typeof postgres.propertyValuations>, PropertyValuation>;

type _NewPropertyValuationIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.propertyValuations>>, NewPropertyValuation>;
type _NewPropertyValuationIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.propertyValuations>>, NewPropertyValuation>;

type _LoanFromSqlite = Satisfies<Loan, InferSelectModel<typeof sqlite.loans>>;
type _LoanFromPostgres = Satisfies<Loan, InferSelectModel<typeof postgres.loans>>;
type _SqliteLoanFromPort = Satisfies<InferSelectModel<typeof sqlite.loans>, Loan>;
type _PostgresLoanFromPort = Satisfies<InferSelectModel<typeof postgres.loans>, Loan>;

type _NewLoanIntoSqlite = Satisfies<Partial<InferInsertModel<typeof sqlite.loans>>, NewLoan>;
type _NewLoanIntoPostgres = Satisfies<Partial<InferInsertModel<typeof postgres.loans>>, NewLoan>;

type _LoanEventFromSqlite = Satisfies<LoanEvent, InferSelectModel<typeof sqlite.loanEvents>>;
type _LoanEventFromPostgres = Satisfies<LoanEvent, InferSelectModel<typeof postgres.loanEvents>>;
type _SqliteLoanEventFromPort = Satisfies<InferSelectModel<typeof sqlite.loanEvents>, LoanEvent>;
type _PostgresLoanEventFromPort =
  Satisfies<InferSelectModel<typeof postgres.loanEvents>, LoanEvent>;

type _NewLoanEventIntoSqlite =
  Satisfies<Partial<InferInsertModel<typeof sqlite.loanEvents>>, NewLoanEvent>;
type _NewLoanEventIntoPostgres =
  Satisfies<Partial<InferInsertModel<typeof postgres.loanEvents>>, NewLoanEvent>;

/* -------------------------------------------------------------------------- */

test("every row type is asserted in BOTH directions, on BOTH dialects", () => {
  /* EVERYTHING ABOVE IS A TYPE ALIAS, so `npx tsc --noEmit` is what runs it and
     this file has nothing at runtime to fail. That leaves one gap a reader can
     open by hand: `Satisfies` with its arguments the other way round still
     compiles, and so does a file with the reverse direction deleted as
     "redundant". Both halves are only meaningful as a pair — the forward one is
     the criterion, the reverse one is what catches a column added to both
     schemas and forgotten in the port — so the file checks its own source for
     all twelve.

     A SOURCE SCAN, WHICH IS WHAT `scope-audit.test.ts` AND
     `adapter-boundaries.test.ts` BOTH DO for the same reason: the property is
     about what the code says, and there is no value at runtime that holds it. */
  /* Whitespace collapsed, because the declarations above are wrapped to the
     line length and a scan for `= Satisfies<` found only the short ones. A
     check that silently matched four of twelve is the shape of failure this
     repository keeps writing down. */
  const source = readFileSync("src/storage/__tests__/row-shapes.test.ts", "utf8")
    .replace(/\s+/g, " ");

  /* BOTH ARGUMENTS OF BOTH DIRECTIONS, which the first version did not pin.
     It checked that the forward alias opened `Satisfies<User,` and that the
     reverse alias opened `Satisfies<` at all — so `Satisfies<User, User>`
     satisfied both, and a reverse alias comparing the port against ITSELF
     would have read as a passing check while asserting a tautology. The table
     below names the schema object each row type must be compared against, so
     the assertion is about the pair and not about the shape of the line. */
  const PAIRS = [
    { row: "User", table: "users" },
    { row: "Account", table: "accounts" },
    { row: "Transaction", table: "transactions" },
    /* khipu-private#146 — the import and price rows. Listed here and not only declared
       above, because a declaration deleted as "redundant" is exactly what this
       scan exists to catch. */
    { row: "StoredConnection", table: "connections" },
    { row: "Holding", table: "holdings" },
    { row: "StoredImport", table: "imports" },
    { row: "Security", table: "securities" },
    { row: "SecurityOverride", table: "securityOverrides" },
    { row: "SecurityLabel", table: "securityLabels" },
    /* --- khipu-private#145 --- The equity five and the rules. `budgets` is absent because
       the port declares no row for it — `src/domain/budgets.ts` says why — so
       there is nothing for the aliases above to compare.

       `type` IS SEPARATE FROM `row` FOR THESE SIX, and the reason is in
       `src/domain/equity.ts`: `src/lib/equity.ts` already owns `Grant`,
       `Tranche` and `Liquidation` as READ MODELS — a grant with its employer's
       name, its terms folded into one object and its children attached — so the
       port's row types are prefixed `Stored`. The alias names stay short
       (`_GrantFromSqlite`) and the type they compare is the long one, which is
       what this field keeps in step. Without it the pin asks for
       `Satisfies<Grant, …>` and would be satisfied by comparing the port
       against the wrong type entirely. --- */
    { row: "Employer", table: "employers", type: "StoredEmployer" },
    { row: "Grant", table: "grants", type: "StoredGrant" },
    { row: "Liquidation", table: "liquidations", type: "StoredLiquidation" },
    { row: "Tranche", table: "tranches", type: "StoredTranche" },
    { row: "FinancingEvent", table: "financingEvents", type: "StoredFinancingEvent" },
    { row: "Rule", table: "rules", type: "StoredRule" },
    /* -- khipu-private#144 ------------------------------------------------------------- */
    { row: "Property", table: "properties" },
    { row: "PropertyCost", table: "propertyCosts" },
    { row: "PropertyInstalment", table: "propertyInstalments" },
    { row: "PropertyValuation", table: "propertyValuations" },
    { row: "Loan", table: "loans" },
    { row: "LoanEvent", table: "loanEvents" },
    /* --------------------------------------------------------------------- */
  ] as const;

  const missing: string[] = [];
  for (const pair of PAIRS) {
    const { row, table } = pair;
    // The domain type's own name, which is the alias infix unless khipu-private#145's
    // `Stored` prefix applies — see the note on the table above.
    const type: string = "type" in pair ? pair.type : row;
    for (const dialect of ["Sqlite", "Postgres"] as const) {
      const schema = dialect === "Sqlite" ? "sqlite" : "postgres";
      const inferred = `InferSelectModel<typeof ${schema}.${table}>`;

      // Forward: the adapter's row is a valid domain row. The criterion itself.
      if (!source.includes(`type _${row}From${dialect} = Satisfies<${type}, ${inferred}>`)) {
        missing.push(`_${row}From${dialect} = Satisfies<${type}, ${inferred}>`);
      }
      // Reverse: the port is not narrower than the row it claims to describe.
      if (!source.includes(`type _${dialect}${row}FromPort = Satisfies<${inferred}, ${type}>`)) {
        missing.push(`_${dialect}${row}FromPort = Satisfies<${inferred}, ${type}>`);
      }
    }
  }

  assert.deepEqual(
    missing,
    [],
    "row-shapes.test.ts has stopped asserting these exact pairs:\n  " + missing.join("\n  ")
    + "\n\nBoth arguments are pinned, not just the first: `Satisfies<User, User>` compiles"
    + "\nand asserts nothing. See the header for why the reverse direction is not"
    + "\nredundant either.",
  );
});
