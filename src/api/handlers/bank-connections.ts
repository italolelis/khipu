/* ---------------------------------------------------------------------------
   BANKS CONNECTED THROUGH THE AGGREGATOR, OVER HTTP (#82). Each handler calls the
   Operation Settings calls (`src/services/bank-connections.ts`) and maps the wire:
   snake_case, UPPER_SNAKE enums, ISO times.

   WHAT IS NOT HERE, AND WHY. Starting a permission (`startBankConsent`) ends with
   the reader at their bank, in a browser, and completes through the callback under
   their session: an agent can do nothing with the URL but hand it to the owner, who
   starts it from Settings. A sync is `POST /syncs` with the bank's `source_id`, and
   from a token it is a BACKGROUND fetch: the PSU headers say the reader is present,
   and a token's request is not the reader at the bank (ADR-0017).
--------------------------------------------------------------------------- */
import {
  disconnectBank as disconnectBankOp, listBankConnections as listBankConnectionsOp,
  listBanks as listBanksOp, type BankConnectionView,
} from "@/services/bank-connections";
import { need, type Handler } from "../handler-types";
import { writeCall } from "./writes";
import type { components } from "../generated/openapi";

type WireBankConnection = components["schemas"]["BankConnection"];

const iso = (seconds: number | null): string | null =>
  seconds === null ? null : new Date(seconds * 1000).toISOString();

/** camelCase or kebab-case to UPPER_SNAKE: `counterpartyIban` → `COUNTERPARTY_IBAN`, `sign-conflict` → `SIGN_CONFLICT`. */
const upper = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/-/g, "_").toUpperCase();

const STATE = { configured: "CONFIGURED", connected: "CONNECTED", error: "ERROR", expired: "EXPIRED" } as const;

export function toWire(c: BankConnectionView): WireBankConnection {
  return {
    source_id: c.sourceId, bank_name: c.bankName, state: STATE[c.state], state_detail: c.stateDetail,
    last_synced_at: iso(c.lastSyncedAt), renew_by: iso(c.renewBy), days_left: c.daysLeft,
    renewal_notice: c.renewalNotice, consent_status: c.consentStatus ? upper(c.consentStatus) : null,
    accounts: c.accounts,
    sends: c.sends && {
      fetched_at: iso(c.sends.at)!,
      booked: c.sends.booked,
      gaps: c.sends.gaps.map((g) => ({ field: upper(g.field), missing: g.missing, of: g.of, sentence: g.sentence })),
      refused: c.sends.refused.map((r) => ({ reason: upper(r.reason), count: r.count, sentence: r.sentence })),
      withheld: c.sends.withheld,
      missing_accounts: c.sends.missingAccounts,
    },
  };
}

export const listBanks: Handler<"listBanks"> = async ({ ctx, query }) => {
  const out = await listBanksOp(need(ctx), { country: query.country });
  return {
    status: 200,
    body: {
      country: out.country,
      items: out.banks.map((b) => ({
        name: b.name, country: b.country, source_id: b.sourceId, beta: b.beta,
        max_consent_days: Math.floor(b.maxConsentSeconds / 86_400),
      })),
    },
  };
};

export const listBankConnections: Handler<"listBankConnections"> = async ({ ctx }) => {
  const out = await listBankConnectionsOp(need(ctx), undefined);
  return {
    status: 200,
    body: {
      connect: { available: out.connect.available, redirect_url: out.connect.url, reason: out.connect.reason },
      items: out.connections.map(toWire),
    },
  };
};

export const disconnectBank: Handler<"disconnectBank"> = async ({ ctx, path, query }) => {
  const w = writeCall({ query, headers: {} });
  const out = await disconnectBankOp(need(ctx), { sourceId: path.source_id, force: query.force === true }, w.options);
  return {
    status: 200,
    body: {
      deleted: { id: path.source_id, note: out.message, effects: { sessions_ended: out.sessionEnded ? 1 : 0 } },
      ...w.marker(),
    },
    headers: w.headers(),
  };
};
