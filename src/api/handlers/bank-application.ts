/* ---------------------------------------------------------------------------
   THE READER'S BANK-CONNECTIONS APPLICATION OVER HTTP (#81, spec #73). Every
   handler calls the Operation Settings calls (`src/services/bank-application.ts`)
   and only maps the wire shape: snake_case, `state` as an UPPER_SNAKE_CASE enum,
   times as ISO strings.

   THE KEY IS NOT HERE. Making and replacing it are `sessionOnly` (ADR-0010,
   "credential storage") and have no operation in the spec, so a token can read the
   application's state and download the PUBLIC half, set the id, test it and remove
   it, and cannot mint or replace the key a sync would sign with. Nothing a handler
   returns carries the private key or anything derived from it, and the types
   below could not carry one: `BankApplicationView` has no field for it.

   A DELETE answers the shared `{ deleted }` shape with what happened in `effects`
   (counts) and `note` (what to do next), the way every other DELETE does.
--------------------------------------------------------------------------- */
import {
  getBankApplication as getBankApplicationOp, getBankApplicationPublicKey as getPublicKeyOp,
  removeBankApplication as removeBankApplicationOp, saveBankApplicationId as saveIdOp,
  testBankApplication as testBankApplicationOp, type BankApplicationView, type ApplicationState,
} from "@/services/bank-application";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { writeCall } from "./writes";
import type { components } from "../generated/openapi";

type WireApplication = components["schemas"]["BankApplication"];

const iso = (seconds: number | null): string | null =>
  seconds === null ? null : new Date(seconds * 1000).toISOString();

const STATE = { none: "NONE", configured: "CONFIGURED", connected: "CONNECTED", error: "ERROR" } as const satisfies Record<ApplicationState, string>;

export function toWire(a: BankApplicationView): WireApplication {
  return {
    state: STATE[a.state], state_detail: a.stateDetail, has_key: a.hasKey, application_id: a.appId,
    key_algorithm: a.keyAlgorithm, key_type: a.keyType, key_created_at: iso(a.keyCreatedAt),
    key_age_days: a.keyAgeDays, rotation_suggested: a.rotationSuggested, last_tested_at: iso(a.lastTestedAt),
  };
}

export const getBankApplication: Handler<"getBankApplication"> = async ({ ctx }) => ({
  status: 200, body: toWire(await getBankApplicationOp(need(ctx), undefined)),
});

export const getBankApplicationPublicKey: Handler<"getBankApplicationPublicKey"> = async ({ ctx }) => {
  const k = await getPublicKeyOp(need(ctx), undefined);
  return {
    status: 200,
    body: { public_key: k.publicKey, algorithm: k.algorithm, key_type: k.keyType, key_created_at: iso(k.keyCreatedAt)! },
  };
};

export const saveBankApplicationId: Handler<"saveBankApplicationId"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  /* A merge patch could say `null` to clear a member; the id cannot be cleared, only replaced. */
  if (typeof body.application_id !== "string") {
    throw new ApiProblem("invalid-request", "Send `application_id` as a string.");
  }
  const out = await saveIdOp(need(ctx), { appId: body.application_id }, w.options);
  return { status: 200, body: { ...toWire(out), ...w.marker() }, headers: w.headers() };
};

export const testBankApplication: Handler<"testBankApplication"> = async ({ ctx, query, body }) => {
  const w = writeCall({ query, headers: {} });
  const out = await testBankApplicationOp(
    need(ctx), { country: body.country, redirectUrl: body.redirect_url }, w.options,
  );
  return {
    status: 200,
    body: {
      ok: out.ok, detail: out.detail, production: out.production, application_name: out.applicationName,
      bank_count: out.bankCount, country: out.country, application: toWire(out.application), ...w.marker(),
    },
    headers: w.headers(),
  };
};

export const removeBankApplication: Handler<"removeBankApplication"> = async ({ ctx, query }) => {
  const w = writeCall({ query, headers: {} });
  const out = await removeBankApplicationOp(need(ctx), { force: query.force === true }, w.options);
  return {
    status: 200,
    body: {
      deleted: {
        id: "bank-application", note: out.message,
        effects: { ended_sessions: out.endedSessions, failed_sessions: out.failed.length, connections_kept: out.connectionsKept },
      },
      ...w.marker(),
    },
    headers: w.headers(),
  };
};
