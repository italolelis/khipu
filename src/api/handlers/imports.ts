/* ---------------------------------------------------------------------------
   STAGED IMPORTS OVER HTTP (khipu-private#249). The same Service functions the Import screen's
   actions call (`src/services/imports.ts`), so a screen and an agent that upload
   a Statement reach one parser, one limit and one commit.

   `POST /imports` takes `multipart/form-data` — the dispatcher hands the handler
   the `File` itself — and answers `201` with `Location` and the Staged Import,
   preview inside. `POST /imports/{id}/commit` applies the STORED bytes. A refused
   file (too large, no adapter, nothing in it) is `422 refused`; an id that is
   expired, spent or somebody else's is `404`, indistinguishable from one that
   never existed. The size is checked by the Service, after the body has been
   read; the framework's own cap on the screen's action is derived from the same
   constant (`src/lib/sources/upload-limit.ts`).
--------------------------------------------------------------------------- */
import {
  commitStagedImport as commitOp, getStagedImport as getOp, stageImport as stageOp,
  listStatementInstitutions as institutionsOp,
  type CommittedImport, type StagedImport,
} from "@/services/imports";
import { ApiProblem } from "../problem";
import { numberFigure } from "../figure";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall } from "./writes";
import type { components } from "../generated/openapi";

type WireStaged = components["schemas"]["StagedImport"];
type WireCommitted = components["schemas"]["CommittedImport"];

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

export function toWireStaged(s: StagedImport): WireStaged {
  const p = s.preview;
  return {
    id: s.id,
    file_name: s.fileName,
    source: s.source,
    created_at: iso(s.createdAt),
    expires_at: iso(s.expiresAt),
    preview: {
      summary: {
        inserted: p.summary.inserted, existing: p.summary.existing, covered_rows: p.summary.coveredRows ?? 0,
        internal: p.summary.internal,
        uncategorised: p.summary.uncategorised, accounts: p.summary.accounts,
        warnings: p.summary.warnings, unknown: p.summary.unknown,
      },
      accounts: p.accounts.map((a) => ({ id: a.id, name: a.name, is_new: a.isNew })),
      range: p.range ?? null,
      holdings: p.holdings.map((h) => ({
        name: h.name, isin: h.isin ?? null, before: h.before ?? null, after: h.after ?? null,
        status: h.status,
        delta_pct: numberFigure(h.deltaPct ?? { withheld: deltaWhy(h.before, h.after) }),
      })),
      // `?? []`: a preview staged before #84 is stored JSON without the field.
      covered: (p.covered ?? []).map((c) => ({
        account_id: c.accountId, account: c.account, route: c.route.toUpperCase(), from: c.from, to: c.to, rows: c.rows,
      })),
      extends_history_to: p.extendsHistoryTo ?? null,
      crypto: p.crypto
        ? { read: p.crypto.read, enriched: p.crypto.enriched, created: p.crypto.created, refused: p.crypto.refused }
        : null,
    },
  };
}

/** Why a holding has no change to state as a share: the condition, not the absence. */
const deltaWhy = (before: number | null | undefined, after: number | null | undefined): string =>
  !before ? "this position was not held before the import, so a change cannot be stated as a share of it"
    : !after ? "this position is not held after the import, so the change is the whole of it"
      : "the change could not be worked out from the quantities before and after";

const toWireCommitted = (c: CommittedImport): WireCommitted => ({
  id: c.id, source: c.source, inserted: c.inserted, existing: c.existing,
  warnings: c.warnings, message: c.message,
});

export const stageImport: Handler<"stageImport"> = async ({ request, ctx, query, headers, body }) => {
  const form = body as unknown as { file: unknown; source_id?: string };
  const file = form.file;
  if (!(file instanceof File)) {
    throw new ApiProblem("invalid-request", "The body needs a `file` part holding the Statement.",
      { errors: [{ location: "body.file", message: "must be a file" }] });
  }
  const w = writeCall({ query, headers });
  const staged = await stageOp(
    need(ctx),
    { fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), sourceId: form.source_id },
    w.options,
  );
  return {
    status: 201,
    body: { ...toWireStaged(staged), ...w.marker() },
    headers: { location: memberLocation(request, staged.id), ...w.headers() },
  };
};

export const getStagedImport: Handler<"getStagedImport"> = async ({ ctx, path }) => {
  return { status: 200, body: toWireStaged(await getOp(need(ctx), { id: path.id })) };
};

export const commitStagedImport: Handler<"commitStagedImport"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await commitOp(need(ctx), { id: path.id }, w.options);
  return { status: 200, body: { ...toWireCommitted(out), ...w.marker() }, headers: w.headers() };
};

export const listStatementInstitutions: Handler<"listStatementInstitutions"> = async ({ ctx }) => ({
  status: 200,
  body: {
    items: (await institutionsOp(need(ctx), undefined)).map((i) => ({
      id: i.id, name: i.name,
      ...(i.country === null ? {} : { country: i.country }),
      formats: i.formats.map((f) => f.toUpperCase() as "CSV" | "OFX" | "PDF"),
    })),
  },
});
