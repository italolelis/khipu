/* ---------------------------------------------------------------------------
   SOURCES AND SYNCS OVER HTTP (khipu-private#248). Every handler calls the Operation the
   Settings screen and the Sources page call (`src/services/sources.ts`) and only maps
   the wire shape: snake_case, `state` and `range` as UPPER_SNAKE_CASE enums (the
   Zalando ruleset's spelling), times as ISO strings.

   STORING CREDENTIALS IS FOR AN APP SESSION ALONE (#191, ADR-0045). `connectSource`
   is `sessionOnly` (ADR-0010), so a PAT or an Auth0 token is refused by the Operation
   before the bank is contacted, whatever its Permissions. It takes no
   `Idempotency-Key`: a `PUT` of the same key is already the same outcome, and a stored
   key would keep a fingerprint of the credentials. A `GET /connections` shows what is
   connected and the answer to "is it working" and nothing a stolen token could replay:
   no secret and no fingerprint of one.

   THE VERBS. A test is `POST /connections/{source_id}/tests`, which the ruleset
   asks for in place of a `/test` verb: it creates an event and answers `200` with
   the verdict, as `/rule-applications` does. A sync is `POST /syncs`, `202` with
   the job(s), the shape `POST /price-refreshes` set (see `./jobs.ts`).

   ONE ENDPOINT FOR ONE OR ALL, AND EXPLICIT. `{ "source_id": "bunq" }` or
   `{ "all": true }`, never `{}`: an empty body that means "every bank" is a
   request nobody meant to make. The body schema cannot say "exactly one of" in a
   way the generated types keep, so the handler does, as a 400.

   A SYNC HERE IS THE READER'S (#193). Whoever holds the token is the owner
   (ADR-0011), so the request's `Psu-*` headers are forwarded and an Aggregator
   does not count the fetch as an unattended one.

   A SECOND SYNC OF A SOURCE THAT IS RUNNING is `409 already-running` for one
   Source, the same answer as a second price refresh. For `all` it is data, not an
   error (`skipped`), because the other Sources should still start; only when
   EVERY one was already running is it the 409.
--------------------------------------------------------------------------- */
import {
  connectSource as connectSourceOp, disconnectSource as disconnectSourceOp, listConnections as listConnectionsOp,
  listSources as listSourcesOp,
  requestSync, requestSyncAll, testConnection, type ConnectionView, type SyncRange,
} from "@/services/sources";
import { psuHeadersFrom } from "@/services/bank-connections";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { acceptedJob, toWire as jobToWire } from "./jobs";
import { writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type WireConnection = components["schemas"]["Connection"];
type WireRange = NonNullable<components["schemas"]["SyncRequest"]["range"]>;

const iso = (seconds: number | null): string | null =>
  seconds === null ? null : new Date(seconds * 1000).toISOString();

/* `EXPIRED` (#82): a Consent that ended, which the reader renews. Not `ERROR`. */
const STATE = { configured: "CONFIGURED", connected: "CONNECTED", error: "ERROR", expired: "EXPIRED" } as const;

export function toWire(c: ConnectionView): WireConnection {
  return {
    source_id: c.sourceId, source_name: c.sourceName, state: STATE[c.state], state_detail: c.stateDetail,
    last_tested_at: iso(c.lastTestedAt), last_synced_at: iso(c.lastSyncedAt),
  };
}

const RANGE: Record<WireRange, SyncRange> = { RECENT: "recent", YTD: "ytd", YEAR: "year", ALL: "all" };

export const listConnections: Handler<"listConnections"> = async ({ ctx }) => {
  const items = await listConnectionsOp(need(ctx), undefined);
  return { status: 200, body: { items: items.map(toWire) } };
};

export const listSources: Handler<"listSources"> = async ({ ctx }) => ({
  status: 200,
  body: {
    items: (await listSourcesOp(need(ctx), undefined)).map((s) => ({
      id: s.id, name: s.name,
      fields: s.fields.map((f) => ({
        name: f.key, label: f.label, required: f.required, secret: f.type === "secret",
        ...(f.options ? { options: [...f.options] } : {}),
        ...(f.placeholder ? { placeholder: f.placeholder } : {}),
        ...(f.help ? { help: f.help } : {}),
      })),
    })),
  },
});

export const connectSource: Handler<"connectSource"> = async ({ ctx, path, query, body }) => {
  const w = writeCall({ query, headers: {} });
  const out = await connectSourceOp(need(ctx), { sourceId: path.source_id, credentials: body.credentials }, w.options);
  return { status: 200, body: { ...toWire(out.connection), ...w.marker() }, headers: w.headers() };
};

export const disconnectSource: Handler<"disconnectSource"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await disconnectSourceOp(need(ctx), { sourceId: path.source_id }, w.options);
  return deleted(w, path.source_id, out);
};

export const createConnectionTest: Handler<"createConnectionTest"> = async ({ ctx, path, query }) => {
  const w = writeCall({ query, headers: {} });
  const out = await testConnection(need(ctx), { sourceId: path.source_id }, w.options);
  return {
    status: 200,
    body: { source_id: out.sourceId, ok: out.ok, detail: out.detail, connection: toWire(out.connection), ...w.marker() },
    headers: w.headers(),
  };
};

export const createSync: Handler<"createSync"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const named = body.source_id !== undefined;
  if (named === (body.all === true)) {
    throw new ApiProblem("invalid-request", "Send exactly one of `source_id` and `all: true`.");
  }
  /* An EXTENSIBLE enum is not enforced by the validator (a later server may add
     a value), so an unknown one is this handler's to refuse. */
  if (body.range !== undefined && !Object.hasOwn(RANGE, body.range)) {
    throw new ApiProblem("invalid-request", `range must be one of ${Object.keys(RANGE).join(", ")}.`);
  }
  const range = body.range === undefined ? undefined : RANGE[body.range];

  /* THE CALLER'S OWN HEADERS GO TO THE BANK, as the web's Sync button sends them (ADR-0017, #193). */
  const psu = psuHeadersFrom(request.headers);
  const out = body.source_id !== undefined
    ? { jobs: [await requestSync(need(ctx), { sourceId: body.source_id, range, psu }, w.options)], skipped: [] as string[] }
    : await requestSyncAll(need(ctx), { range, psu }, w.options);
  return acceptedJob(request, w, out.jobs, {
    items: out.jobs.map((j) => jobToWire(j, request)), skipped: out.skipped,
  });
};
