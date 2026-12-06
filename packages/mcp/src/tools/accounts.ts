/* ---------------------------------------------------------------------------
   `list_accounts`: mirrors `GET /accounts` (ADR-0012), with ONE reshaping.

   The wire carries a bare `balance: null` for an account nobody has a figure for, and
   `base_balance: null` for one with no exchange rate. A null is the silence this
   package refuses, so each becomes a figure here: KNOWN with its provenance (the bank's
   own `reported`, or a sum Khipu worked out, `derived`) or WITHHELD with the reason. A
   converted figure keeps the provenance of the balance it was converted from. Other
   unrecorded facts are omitted.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { MoneyFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

type WireAccount = {
  id: string; name: string; kind: string; currency: string; institution: string | null; institution_label: string;
  origin: string; external_id: string | null; transaction_count: number; last_activity: string | null;
  balance: number | null; base_balance: number | null; convertible: boolean; balance_as_of: string | null;
  balance_source: string | null; derived_from: { rows: number; from: string; across: string } | null;
  ownership_share: number | null;
};

const Account = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  currency: z.string(),
  institution: z.string().optional(),
  institution_label: z.string(),
  origin: z.string(),
  external_id: z.string().optional(),
  transaction_count: z.number(),
  last_activity: z.string().optional(),
  balance: MoneyFigure,
  base_balance: MoneyFigure,
  convertible: z.boolean(),
  balance_as_of: z.string().optional(),
  derived_from: z.object({ rows: z.number(), from: z.string(), across: z.string() }).optional(),
  /** The reader's share for tax forms, as they set it; omitted when they have not and the default applies. */
  ownership_share: z.number().optional(),
});

export const AccountList = z.object({ base_currency: z.string(), items: z.array(Account) });

function figures(a: WireAccount, base: string): Pick<z.infer<typeof Account>, "balance" | "base_balance"> {
  if (a.balance === null) {
    const reason = "no balance is recorded for this account, and none could be derived from its transactions";
    return { balance: { status: "WITHHELD", reason }, base_balance: { status: "WITHHELD", reason } };
  }
  const provenance = a.balance_source === "reported" ? "REPORTED" : "DERIVED";
  const balance: z.infer<typeof MoneyFigure> = {
    status: "KNOWN", value: { amount: a.balance, currency: a.currency }, provenance,
    ...(a.derived_from ? { derived_from: [`${a.derived_from.rows} transaction(s) from ${a.derived_from.from} across ${a.derived_from.across}`] } : {}),
  };
  if (a.base_balance === null) {
    return { balance, base_balance: { status: "WITHHELD", reason: `no exchange rate from ${a.currency} to ${base} is stored, so this account is in no total` } };
  }
  return { balance, base_balance: { status: "KNOWN", value: { amount: a.base_balance, currency: base }, provenance } };
}

export const listAccounts = defineTool({
  name: "list_accounts",
  title: "List accounts",
  description:
    "Every account the owner has, with its balance in its own currency (`balance`) and in the reporting currency (`base_balance`). "
    + "A balance is KNOWN with its provenance, REPORTED (the bank's own figure) or DERIVED (a sum Khipu worked out from the account's rows, which says what it summed), or WITHHELD with the reason. "
    + "An account with no balance is withheld, not zero; one with no exchange rate has a withheld `base_balance` and is in no total (`convertible` is false). "
    + "A fact that is not recorded (`institution`, `external_id`, `last_activity`) is omitted, not null. "
    + "Needs the khipu.accounts.read Permission.",
  permissions: ["khipu.accounts.read"],
  inputSchema: z.object({}),
  outputSchema: AccountList,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<{ items: WireAccount[]; base_currency: string }>((c) => c.GET("/accounts"));
    if (!r.ok) return r.result;
    const { base_currency } = r.data;
    const items = r.data.items.map((a) => {
      const { balance: _b, base_balance: _bb, balance_source: _s, ...rest } = a;
      return { ...dropNulls(rest), ...figures(a, base_currency) };
    });
    const withheld = items.filter((a) => a.balance.status === "WITHHELD").length;
    return success(
      { base_currency, items },
      `${items.length} account(s)${withheld ? `, ${withheld} with no balance (withheld)` : ""}; reporting currency ${base_currency}.`,
    );
  },
});
