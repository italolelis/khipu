/* ---------------------------------------------------------------------------
   `getAccounts` AND `getAccount` — the API's view of the Accounts read.

   Both call the SAME Operation the Accounts page calls (`getAccountsOverview`),
   so the screen and an agent cannot disagree about a balance or its provenance.
   The handler's own work is the mapping to the wire shape: snake_case
   (ADR-0009), and `transactions` renamed `transaction_count` because on the wire
   a field called `transactions` reads as the collection.

   ONE ACCOUNT IS A FILTER OVER THE OWNER'S OWN LIST. The Operation is scoped by
   the token's user, so an id belonging to somebody else is simply absent from
   what it returns and answers 404, indistinguishable from an id that never
   existed. A 403 would confirm that the id is real.

   THE WRITES (khipu-private#241) CALL THE SAME Operations AS THE ACCOUNTS SCREEN. Each returns
   the account as it stands after the write, read inside the write's transaction,
   so a dry run answers with the account the real call would have made even
   though the row is rolled back. `writes.ts` says how dry runs and replays are
   marked. Create is `201` with `Location`; update is a merge patch; delete is
   `204`. "No such account" reaches here as `OperationNotFound` and the
   dispatcher answers 404.

   The Operation also derives the page's currency choices, which the API does
   not return; accounts are bounded by human effort (AGENTS.md's pagination
   table), so the list is not paged.
--------------------------------------------------------------------------- */
import type { AccountOverview } from "@/lib/accounts";
import {
  createAccount as createAccountOp, deleteAccount as deleteAccountOp, getAccountsOverview,
  updateAccount as updateAccountOp,
} from "@/services/accounts";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type WireAccount = components["schemas"]["Account"];

export function toWire(a: AccountOverview): WireAccount {
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    currency: a.currency,
    institution: a.institution,
    institution_label: a.institutionLabel,
    origin: a.origin,
    external_id: a.externalId,
    transaction_count: a.transactions,
    last_activity: a.lastActivity,
    balance: a.balance,
    base_balance: a.baseBalance,
    convertible: a.convertible,
    balance_as_of: a.balanceAsOf,
    balance_source: a.balanceSource,
    derived_from: a.derivedFrom,
    ownership_share: a.ownershipShare,
  };
}

export const getAccounts: Handler<"getAccounts"> = async ({ ctx }) => {
  const data = await getAccountsOverview(need(ctx), undefined);
  return { status: 200, body: { items: data.accounts.map(toWire), base_currency: data.baseCurrency } };
};

export const getAccount: Handler<"getAccount"> = async ({ ctx, path }) => {
  const data = await getAccountsOverview(need(ctx), undefined);
  const found = data.accounts.find((a) => a.id === path.id);
  if (!found) throw new ApiProblem("not-found", "There is no such account.");
  return { status: 200, body: toWire(found) };
};

export const createAccount: Handler<"createAccount"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createAccountOp(need(ctx), body, w.options);
  return {
    status: 201,
    body: { ...toWire(out.account), ...w.marker() },
    headers: { location: memberLocation(request, out.account.id), ...w.headers() },
  };
};

export const updateAccount: Handler<"updateAccount"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  /* #47: the wire's snake_case share onto the Service's patch; the rest are the same names. */
  const { ownership_share, ...rest } = body;
  const patch = { ...rest, ...(ownership_share !== undefined ? { ownershipShare: ownership_share } : {}) };
  const out = await updateAccountOp(need(ctx), { id: path.id, patch }, w.options);
  return { status: 200, body: { ...toWire(out.account), ...w.marker() }, headers: w.headers() };
};

export const deleteAccount: Handler<"deleteAccount"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteAccountOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out, { transactions: out.impact.transactions, balances: out.impact.balances, holdings: out.impact.holdings });
};
