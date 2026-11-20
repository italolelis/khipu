/* ---------------------------------------------------------------------------
   WHAT EVERY WRITE HANDLER SHARES: `dry_run`, `Idempotency-Key`, and how their
   outcome is said on the wire. khipu-private#241 set the conventions; copy them, do not
   re-derive them.

   THE HANDLER HOLDS NO IDEMPOTENCY OR DRY-RUN LOGIC. It passes the two inputs to
   the Operation as `RunOptions` and reports what came back. The mechanism is in
   `src/services/operation.ts`, so the server action and the API cannot disagree
   about what a retry or a preview does.

   HOW THE OUTCOME IS SAID:
     - a dry run: `"dry_run": true` in the body, and always a `Dry-Run: true`
       header (a body-less reply, which a `PUT` that answers `204` still is, has
       only the header to say so);
     - a replay: `Idempotent-Replayed: true`. The body and status are the first
       call's, which is the point; the header is how a client that cares can tell.

   `dry_run` AND THE KEY ARE DECLARED ONCE, as `components.parameters.DryRun` and
   `IdempotencyKey` in api/openapi.yaml, and every write operation references them.
--------------------------------------------------------------------------- */
import type { RunOptions, RunReport } from "@/services/operation";

type WriteInputs = {
  query: { dry_run?: boolean };
  headers: { "Idempotency-Key"?: string };
};

export type WriteCall = {
  options: RunOptions;
  dryRun: boolean;
  /** The response headers that say what happened, to spread into the reply. */
  headers(): Record<string, string>;
  /** `{ dry_run: true }` on a dry run, nothing otherwise; spread into a body. */
  marker(): { dry_run?: true };
};

export function writeCall({ query, headers }: WriteInputs): WriteCall {
  const dryRun = query.dry_run === true;
  const report: RunReport = {};
  return {
    options: { dryRun, idempotencyKey: headers["Idempotency-Key"], report },
    dryRun,
    headers: () => ({
      ...(dryRun ? { "dry-run": "true" } : {}),
      ...(report.replayed ? { "idempotent-replayed": "true" } : {}),
    }),
    marker: () => (dryRun ? { dry_run: true } : {}),
  };
}

/** The collection's own path with a member appended: `Location` for a `201`. */
export function memberLocation(request: Request, id: string): string {
  const prefix = new URL(request.url).pathname.replace(/\/+$/, "");
  return `${prefix}/${encodeURIComponent(id)}`;
}

/**
 * THE REPLY OF EVERY `DELETE`: `200` with `{ deleted: { id, note?, effects? } }`
 * (the owner's decision; Zalando allows 200 or 204 and a caller that is told what
 * went with the resource does not have to read it first to find out). A dry run is
 * exactly this plus `dry_run: true`, with the `Dry-Run: true` header.
 *
 * `id` IS THE IDENTIFIER FROM THE PATH, as a string, so the body never claims an id
 * the caller did not send. `note` is the Operation's own sentence about what it
 * removed or left alone, when it has one; `effects` are the counts it already
 * returned (an account's transactions, a rule's re-filed rows), never recomputed here.
 */
export function deleted(
  w: WriteCall, id: string | number, out?: object,
  effects?: Record<string, number>,
): {
  status: 200;
  body: { deleted: { id: string; note?: string; effects?: Record<string, number> }; dry_run?: true };
  headers: Record<string, string>;
} {
  const said = (out as { message?: unknown } | undefined)?.message;
  const note = typeof said === "string" && said !== "" ? said : undefined;
  return {
    status: 200,
    body: {
      deleted: { id: String(id), ...(note ? { note } : {}), ...(effects ? { effects } : {}) },
      ...w.marker(),
    },
    headers: w.headers(),
  };
}
