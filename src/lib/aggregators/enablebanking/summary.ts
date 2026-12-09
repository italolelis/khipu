import type { TransactionWalk } from "./client";
import type { AccountKey, MappedTransactions, OptionalField, ReportedBalance } from "./map";
import type { EbAccountResource, EbBalance } from "./wire";

/* ---------------------------------------------------------------------------
   WHAT THE PROBE PRINTS: THE STRUCTURE OF A BANK'S FEED, AND NO VALUE FROM IT.

   The spike (#76) runs against the maintainer's own bank, and what it prints is
   read into issues and notes. So this is built from counts, field names, type
   codes and enumerations only. No amount, date, name, IBAN, reference or id
   reaches it; `summary.test.ts` feeds it distinctive invented values and looks
   for every one. The raw responses stay in a scratch directory for a person to
   read and are never committed.

   What it answers is spec #73's list for the spike: rows mapped and refused by
   reason, how often each optional field arrives, which date field the bank
   fills, whether amounts arrive signed, the balance types seen, and the TLS
   group negotiated.
--------------------------------------------------------------------------- */

export type ProbeAccount = {
  resource: EbAccountResource;
  balances: readonly EbBalance[];
  key: AccountKey;
  balance: ReportedBalance;
  walk: TransactionWalk;
  mapped: MappedTransactions;
};

export type ProbeResult = {
  bank: { name: string; country: string };
  accountsReturned: number;
  /** Null when the handshake could not be measured. */
  tls: { protocol: string | null; group: string | null } | null;
  accounts: ProbeAccount[];
};

const FIELD_LABEL: Record<OptionalField, string> = {
  description: "description",
  counterpartyName: "counterparty name",
  counterpartyIban: "counterparty IBAN",
  entryReference: "entry reference",
  transactionDate: "transaction date",
  bookingDate: "booking date",
  balanceAfter: "balance after",
};

const counts = (m: Record<string, number>) =>
  Object.entries(m).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`).join(", ") || "none";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function structuralSummary(r: ProbeResult): string {
  const lines: string[] = [];
  lines.push(
    r.tls
      ? `TLS: ${r.tls.protocol ?? "protocol unknown"}, group ${r.tls.group ?? "not reported"}`
      : "TLS: not measured",
  );
  lines.push(`Bank: ${r.bank.name} (${r.bank.country}), ${plural(r.accountsReturned, "account")} returned by the session`);

  r.accounts.forEach((a, i) => {
    const { mapped, walk } = a;
    lines.push("");
    lines.push(`Account ${i + 1}: ${a.resource.cash_account_type}, ${a.resource.currency}, keyed by ${a.key.by}`);
    lines.push(`  balance types sent: ${[...new Set(a.balances.map((b) => String(b.balance_type)))].sort().join(", ") || "none"}`);
    /* The withheld reason is built from type and currency codes only (map.ts). */
    lines.push(a.balance.ok ? `  reported balance: ${a.balance.type}` : `  reported balance: withheld. ${a.balance.reason}`);

    const statuses: Record<string, number> = {};
    for (const t of walk.transactions) statuses[String(t.status)] = (statuses[String(t.status)] ?? 0) + 1;
    lines.push(
      `  transactions: ${plural(walk.transactions.length, "row")} in ${plural(walk.pages, "page")}` +
      ` (${plural(walk.emptyPagesWithKey, "empty page")} still carrying a key)`,
    );
    lines.push(`    by status: ${counts(statuses)}`);
    const refused = Object.values(mapped.refused).reduce((s, n) => s + (n ?? 0), 0);
    lines.push(
      `    booked ${mapped.booked}: mapped ${mapped.transactions.length}, refused ${refused}` +
      (refused ? ` (${counts(mapped.refused as Record<string, number>)})` : ""),
    );
    lines.push(`    dated by: transaction_date ${mapped.dateSource.transaction_date}, booking_date ${mapped.dateSource.booking_date}`);
    lines.push(
      `    amounts written: unsigned ${mapped.amountSigns.unsigned}, with a minus ${mapped.amountSigns.minus},` +
      ` with a plus ${mapped.amountSigns.plus}`,
    );
    lines.push(
      `    ids: entry reference ${mapped.idSource.entryReference}, name-based hash ${mapped.idSource.hash};` +
      ` repeated entry references ${mapped.duplicateEntryReferences}`,
    );
    const missing = (Object.keys(FIELD_LABEL) as OptionalField[])
      .map((f) => `${FIELD_LABEL[f]} ${mapped.missing[f]} of ${mapped.booked}`)
      .join(", ");
    lines.push(`    missing: ${missing}`);
  });

  return lines.join("\n");
}
