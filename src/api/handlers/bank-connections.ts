/* ---------------------------------------------------------------------------
   BANKS CONNECTED THROUGH THE AGGREGATOR, OVER HTTP (#82). Each handler calls the
   Operation Settings calls (`src/services/bank-connections.ts`) and maps the wire:
   snake_case, UPPER_SNAKE enums, ISO times.

   GIVING A PERMISSION IS FOR AN APP SESSION ALONE (#192, ADR-0045). It ends with the
   reader at their bank, so an agent can do nothing with the address but hand it over;
   the app opens it, gets the bank's answer back through `/banks/callback`, and
   completes it here with the reader's own `Psu-*` headers, as the web's callback does.
   Neither takes an `Idempotency-Key`: a stored reply would keep a live bank address,
   and a completion is spent with its state. A sync is `POST /syncs` with the bank's `source_id`,
   which forwards the request's `Psu-*` headers (ADR-0017, `./sources.ts`).
--------------------------------------------------------------------------- */
import {
  BankConsentRefused, completeBankConsent as completeBankConsentOp, psuHeadersFrom, startBankConsent as startBankConsentOp,
  disconnectBank as disconnectBankOp, listBankConnections as listBankConnectionsOp,
  listBanks as listBanksOp, type BankConnectionView,
} from "@/services/bank-connections";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { toWire as jobToWire } from "./jobs";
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
    source_id: c.sourceId, bank_name: c.bankName, country: c.country, state: STATE[c.state], state_detail: c.stateDetail,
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

export const startBankConsent: Handler<"startBankConsent"> = async ({ ctx, query, body }) => {
  const w = writeCall({ query, headers: {} });
  const out = await startBankConsentOp(need(ctx), {
    bank: { name: body.bank_name, country: body.country },
    ...(body.valid_until === undefined ? {} : { validUntil: Math.floor(Date.parse(body.valid_until) / 1000) }),
  }, w.options);
  return {
    status: 200,
    body: {
      authorization_url: out.url, source_id: out.sourceId, valid_until: iso(out.validUntil)!, expires_at: iso(out.expiresAt)!,
      ...w.marker(),
    },
    headers: w.headers(),
  };
};

export const completeBankConsent: Handler<"completeBankConsent"> = async ({ request, ctx, body }) => {
  try {
    const out = await completeBankConsentOp(need(ctx), {
      state: body.state, code: body.code, error: body.error, psu: psuHeadersFrom(request.headers),
    });
    return {
      status: 200,
      body: {
        source_id: out.sourceId, bank_name: out.bankName, outcome: upper(out.reason), note: out.message,
        ...(out.job ? { job: jobToWire(out.job, request) } : {}),
      },
    };
  } catch (e) {
    if (e instanceof BankConsentRefused && e.reason === "state-invalid") throw new ApiProblem("bank-consent-state-invalid", e.message);
    throw e;
  }
};
