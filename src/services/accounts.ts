/* ---------------------------------------------------------------------------
   ACCOUNTS, AS A SERVICE. The first feature moved onto ADR-0009's layer, and
   the pattern every later one copies.

   WHAT MOVED HERE IS THE BODY OF `app/accounts/actions.ts`, UNCHANGED IN
   BEHAVIOUR, plus the three reads `(dashboard)/accounts/page.tsx` (now `sources/(tabs)/page.tsx`) made itself.
   The action keeps `currentScope()`, `revalidatePath` and the `{ ok, message }`
   shape the table reads, and nothing else: it is a caller. The same Operations
   are what the API will call, which is the point — a screen and an agent that
   create, rename or delete an account reach the same code and the same audit
   row. `import-graph.test.ts` fails if the action or the page reaches past this
   file to `@/lib` logic or the store.

   REFUSALS THROW `OperationRefused`, they are not returned as `{ ok: false }`:
   the wrapper rolls a refused write back and writes no audit row for it, and the
   Service stays free of a transport's idea of success. The validation messages
   are the ones the UI has always shown.

   THE DELETE PREVIEW IS `deleteAccount` WITH `dryRun`. The old
   `previewDeleteAccount` computed the impact on its own; the commit recomputed
   it. Now the preview runs the real delete, which returns the impact it took,
   and the wrapper rolls it back. `expectTransactions` is optional for that
   reason: a preview has no earlier count to compare against. When given it is
   still checked, because a sync can land between the preview and the button.
--------------------------------------------------------------------------- */
import {
  accountImpact, accountsOverview, freshnessAccount, originOf, type AccountOverview,
} from "@/lib/accounts";
import { today } from "@/lib/clock";
import { sourceFreshness, type Freshness } from "@/lib/source-freshness";
import { staleThresholdsOf } from "@/lib/preferences";
import {
  convertibleCurrencies, currencyOptions, isKnownCurrency, normaliseCurrency,
  type CurrencyOption,
} from "@/lib/money/currency";
import { getProfile } from "@/lib/profile";
import { ACCOUNT_KINDS } from "@/lib/schema";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";
/* --- #47 --- */
/* --- end #47 --- */

const KINDS: readonly string[] = ACCOUNT_KINDS;

const slug = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/* ---------------------------------- reads --------------------------------- */

export type AccountsPageData = {
  accounts: AccountOverview[];
  currencies: Awaited<ReturnType<typeof currencyOptions>>;
  baseCurrency: string;
  /**
   * Which Sources are stale, for the Sources page's hero (#103). The same
   * `sourceFreshness` the rail's count reads (`getFrame`), over the same accounts and
   * the reader's own threshold, so the two cannot disagree. Not on the API's wire:
   * `handlers/accounts.ts` maps the fields it serves.
   */
  freshness: Freshness;
};

/**
 * Everything the Sources screen shows: the rows, the currencies on offer, the reporting
 * one and how fresh each Source is. It is the Accounts read, moved (ADR-0038), and an
 * API caller asking "what accounts do I have" still gets this Operation's accounts.
 */
export const getAccountsOverview = defineOperation({
  name: "getAccountsOverview",
  permission: "khipu.accounts.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<AccountsPageData> => {
    const profile = await getProfile(ctx.scope);
    const accounts = await accountsOverview(ctx.scope, profile.currency);
    return {
      accounts,
      currencies: await currencyOptions(ctx.scope),
      baseCurrency: profile.currency,
      freshness: sourceFreshness(
        accounts.map(freshnessAccount), today(), staleThresholdsOf(profile.preferences),
      ),
    };
  },
});

/**
 * The currencies a form offers, for every screen that asks for one (khipu-private#350).
 *
 * ITS OWN READ, NOT A FIELD ON EACH PAGE'S. Seven forms ask for a currency, on
 * six pages, and one of those pages is drawn from `getRetirement` — which is
 * also `GET /retirement`. Folding the list into the page reads would put three
 * hundred ISO codes into an API response about pensions. Each page asks for
 * this beside its own read instead, and gets the list the Accounts screen
 * offers, ordered by what the reader's accounts already use.
 */
export const getCurrencyOptions = defineOperation({
  name: "getCurrencyOptions",
  permission: "khipu.accounts.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<CurrencyOption[]> => currencyOptions(ctx.scope),
});

/* --------------------------------- writes --------------------------------- */

/**
 * THE ACCOUNT AS THE WRITE LEFT IT, READ INSIDE THE WRITE'S TRANSACTION.
 * An API write answers with the account, and a dry run has to answer with the
 * account the real call would — which no longer exists once the rollback has
 * happened. So the Operation hands it back from within, and the adapter never
 * reads after the fact (where a dry run's row is already gone).
 */
async function overviewOf(ctx: Ctx, id: string): Promise<AccountOverview> {
  const profile = await getProfile(ctx.scope);
  const found = (await accountsOverview(ctx.scope, profile.currency)).find((a) => a.id === id);
  if (!found) throw new Error(`Account ${id} vanished inside its own transaction.`);
  return found;
}

/**
 * An account nothing syncs into — a wallet, a foreign bank with no export.
 *
 * `sourceKey` gets a `manual-` prefix so it shares the namespace with imported
 * accounts without ever colliding: the importer builds keys as
 * `${sourceId}-${externalId}` and no adapter is called "manual". That prefix
 * is also how `originOf` knows this row is the user's alone.
 */
export const createAccount = defineOperation({
  name: "createAccount",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (_in: { name: string; kind: string; currency: string }, out: { id: string }) =>
    `account:${out.id}`,
  run: async (ctx: Ctx, input: { name: string; kind: string; currency: string }) => {
    const clean = input.name.trim();
    if (!clean) throw new OperationRefused("Give the account a name.");
    /* REFUSED, NOT COERCED. This fell back to "cash" when it did not recognise the
       kind, which is the worst available default: cash is the one class that goes
       straight into net worth as liquid, so a typo added money the owner does not
       have. The edit path below already refuses; these now agree. */
    if (!KINDS.includes(input.kind)) throw new OperationRefused("Unknown account kind.");

    const key = `manual-${slug(clean)}`;
    /* khipu-private#147. A LIST AND A `.some()` REPLACES A `WHERE sourceKey = ?` LOOKUP.
       Accounts are bounded by human effort — AGENTS.md's own pagination table
       puts the table at 23 rows on the real database — so the clash check does
       not need its own indexed query. */
    const clash = (await ctx.scope.store.accounts.list()).some((a) => a.sourceKey === key);
    if (clash) throw new OperationRefused(`You already have an account called ${clean}.`);

    const row = await ctx.scope.store.accounts.create({
      name: clean,
      sourceKey: key,
      institution: null,
      kind: input.kind,
      currency: /^[A-Z]{3}$/.test(input.currency) ? input.currency : "EUR",
    });
    return { id: row.id, message: `Created ${row.name}.`, account: await overviewOf(ctx, row.id) };
  },
});

type UpdateInput = {
  id: string; patch: {
    name?: string; kind?: string; currency?: string;
    /* --- #47 --- the reader's Ownership share, a fraction in (0, 1]; null clears it back to the default */
    ownershipShare?: number | null;
    /* --- end #47 --- */
  };
};

/**
 * Rename an account, or change what kind of thing it is.
 *
 * A SYNCED ACCOUNT MAY BE RENAMED BACK. The importer upserts on `sourceKey`
 * and writes the bank's own name, so a rename here survives exactly until the
 * next sync of that source. Rather than block the edit or silently lose it,
 * the caller is told which accounts that applies to — in the message.
 *
 * The kind is not cosmetic: `brokerage` and `pension` are what make a transfer
 * into an account count as saving rather than as movement, so getting it right
 * changes the savings rate.
 */
export const updateAccount = defineOperation<UpdateInput, { changed: boolean; message: string; account: AccountOverview }>({
  name: "updateAccount",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (i) => `account:${i.id}`,
  changed: (out) => out.changed,
  run: async (ctx, input) => {
    const { scope } = ctx;
    const { patch } = input;
    const account = await scope.store.accounts.find(input.id);
    if (!account) throw new OperationNotFound("No such account.");

    const next: { name?: string; kind?: string; currency?: string; ownershipShare?: number | null } = {};
    /* --- #47 --- */
    if (patch.ownershipShare !== undefined) {
      /* A FRACTION ABOVE NOTHING, UP TO ALL OF IT. The check lived in the Tax pack, the
         share's first reader (#47); the field is the reader's and stays (#177). */
      const n = patch.ownershipShare;
      if (n !== null && !(Number.isFinite(n) && n > 0 && n <= 1)) {
        throw new OperationRefused("An Ownership share is a fraction above 0 and at most 1, such as 0.5.");
      }
      if (patch.ownershipShare !== account.ownershipShare) next.ownershipShare = patch.ownershipShare;
    }
    /* --- end #47 --- */
    if (patch.name !== undefined) {
      const clean = patch.name.trim();
      if (!clean) throw new OperationRefused("An account needs a name.");
      next.name = clean;
    }
    if (patch.kind !== undefined) {
      if (!KINDS.includes(patch.kind)) throw new OperationRefused("Unknown account kind.");
      next.kind = patch.kind;
    }
    if (patch.currency !== undefined) {
      // Checked against ISO rather than a list kept here, so a currency the
      // runtime knows about cannot be refused by a stale copy of the standard.
      if (!isKnownCurrency(patch.currency)) {
        throw new OperationRefused(`${patch.currency} is not a currency code.`);
      }
      next.currency = patch.currency;
    }
    /* CHANGING THE CURRENCY REINTERPRETS HISTORY.
     *
     * Amounts are stored as numbers with the account's currency implied. Switch
     * an account from EUR to USD and every transaction ever recorded on it
     * silently becomes a dollar amount — the figures do not move, their meaning
     * does, and nothing on screen changes to say so. That is fine on an empty
     * account and close to unrecoverable on one with years of history, so it is
     * allowed and reported rather than allowed and silent. */
    let currencyNote = "";
    if (next.currency && next.currency !== account.currency) {
      /* khipu-private#147. `reports.accountCounts` REPLACES A RAW `SELECT COUNT(*)`, reusing
         the same read the delete needs — one query answering "how much history
         does this account hold" rather than two shapes of it. */
      const n = (await scope.store.reports.accountCounts(input.id)).transactions;
      if (n > 0) {
        currencyNote =
          ` ${n.toLocaleString()} existing transactions are now read as ${next.currency} — ` +
          `their numbers did not change, but what they mean did.`;
      }
      if (!(await convertibleCurrencies(scope)).has(normaliseCurrency(next.currency))) {
        currencyNote += ` No exchange rate is stored for ${next.currency}, so this account is ` +
          `left out of any total until one is.`;
      }
    }

    // An empty patch writes nothing, and `changed: false` keeps it out of the audit log.
    if (!Object.keys(next).length) {
      return { changed: false, message: "", account: await overviewOf(ctx, input.id) };
    }

    await scope.store.accounts.update(input.id, next);

    const origin = originOf(account.sourceKey, account.institution);
    const renameNote = next.name && origin === "api"
      ? `Renamed. The next sync of ${account.institution} may set it back to the bank's own name.`
      : "Saved.";
    return {
      changed: true, message: (renameNote + currencyNote).trim(), account: await overviewOf(ctx, input.id),
    };
  },
});

/**
 * Delete an account and everything hanging off it.
 *
 * THE COUNT IS PASSED BACK IN, and must still match. Deleting an account
 * cascades to its transactions, balances and holdings — the single most
 * destructive thing this app can do — and an impact summary that was correct
 * when it was rendered is not necessarily correct when the button is pressed;
 * a sync can have landed in between. Re-checking makes the confirmation about
 * the data as it is now rather than as it was a minute ago.
 *
 * A synced account comes back on the next sync, empty. That is worth saying
 * out loud, because "delete" reads as permanent and here it is not.
 *
 * With `dryRun` this IS the preview: it returns the impact it took and the
 * wrapper puts it all back.
 */
export const deleteAccount = defineOperation<
  { id: string; expectTransactions?: number },
  { impact: NonNullable<Awaited<ReturnType<typeof accountImpact>>>; message: string }
>({
  name: "deleteAccount",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (i) => `account:${i.id}`,
  run: async (ctx, input) => {
    const impact = await accountImpact(ctx.scope, input.id);
    if (!impact) throw new OperationNotFound("No such account.");

    if (input.expectTransactions !== undefined && impact.transactions !== input.expectTransactions) {
      throw new OperationRefused(
        `That account now has ${impact.transactions} transactions, not ` +
        `${input.expectTransactions}. Nothing was deleted — look again.`,
      );
    }

    await ctx.scope.store.accounts.remove(input.id);

    return {
      impact,
      message: impact.origin === "manual"
        ? `Deleted ${impact.name} and ${impact.transactions} transactions.`
        : `Deleted ${impact.name} and ${impact.transactions} transactions. It will reappear, ` +
          `empty, the next time that source syncs.`,
    };
  },
});
