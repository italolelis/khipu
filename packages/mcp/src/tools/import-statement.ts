/* ---------------------------------------------------------------------------
   `import_statement`: STDIO ONLY (ADR-0012). Reads a bank or broker export from the
   owner's disk, stages it through `POST /imports`, and on confirmation commits it
   through `POST /imports/{id}/commit`.

   WHY NOT `defineWriteTool`. That mechanism previews with `dry_run=true`, which for an
   upload would send the whole file twice and, worse, stage nothing the commit could
   then apply. An import already has its own two-step shape in the API: the Staged
   Import IS the preview, and committing applies exactly the bytes that were staged.
   So this tool keeps the same contract with the agent (no `confirm` previews and
   changes nothing, `confirm` commits) over that shape, and signs its own handle.

   THE HANDLE binds `{op, args, import id, file SHA-256, key, exp}` and is signed with
   the caller's token, as in `write.ts`. The SHA-256 is of the bytes that were SENT:
   on confirm the file is read again and refused if it no longer hashes the same, so
   what is committed is what the owner was shown, not whatever the path holds now.
   The expiry is the SHORTER of the Staged Import's own (one hour) and the 10 minutes
   every write handle lives (`EXPIRY_MS`); the signing is `write.ts`'s `signHandle`, not a
   copy. Either way the preview states the time: after the staged import's life the API
   has deleted the bytes and a commit would be a 404.

   WHY READING A PATH IS FINE HERE AND NOWHERE ELSE: on stdio the server is a child
   process of the owner's own client, on the owner's own machine, so the path is the
   owner's. A remote HTTP server would be reading ITS host's files for whoever holds a
   token, so `stdioOnly` keeps the tool out of the list in that mode.

   ANNOTATIONS, DECIDED. destructive FALSE: an import only adds rows, keyed on
   `(account, external id)`; nothing is overwritten or lost (holdings are replaced per
   source, and the preview shows the before and after for that reason). idempotent
   TRUE: the same statement imported again adds nothing, and a replayed confirm
   carries the same Idempotency-Key.

   THE SIZE LIMIT is the API's (`upload-limit.ts`, 10 MB). The package may not import
   application code, so the number is repeated here to refuse an over-size file BEFORE
   reading it into memory and uploading it; the API still enforces it, and the test
   sends 10 MB + 1 to prove the two agree.
--------------------------------------------------------------------------- */
import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { z } from "zod/v4";
import { failure } from "../errors.js";
import { NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";
import { argsHash, EXPIRY_MS, signHandle, verifyHandle, type HandlePayload } from "../write.js";

const MAX_STATEMENT_BYTES = 10 * 1024 * 1024;
const STAGED_FOR = "1 hour";
const OP = "import_statement";

const Source = z.object({ id: z.string(), name: z.string() });

const Result = z.object({
  source: Source,
  file_name: z.string().optional(),
  import_id: z.string().optional().describe("The Staged Import's id. Present on a PREVIEW."),
  sha256: z.string().optional().describe("SHA-256 of the file that was staged. Present on a PREVIEW."),
  summary: z.object({
    inserted: z.number().int().describe("Transactions that would be added."),
    existing: z.number().int().describe("Rows already present, which the import leaves alone."),
    internal: z.number().int(),
    uncategorised: z.number().int(),
    accounts: z.number().int(),
    warnings: z.array(z.string()),
    unknown_types: z.number().int().describe("Transaction types the adapter could not classify."),
  }).optional().describe("What the import would do. Present on a PREVIEW."),
  accounts: z.array(z.object({ name: z.string(), is_new: z.boolean() })).optional(),
  range: z.object({ from: z.string(), to: z.string() }).optional().describe("The dates the file covers; absent when it holds no dated rows."),
  extends_history_to: z.string().optional().describe("Set when the file reaches further back than anything already stored."),
  holdings: z.array(z.object({
    name: z.string(),
    status: z.string().describe("new, changed, unchanged or removed. Holdings are replaced per source: check a truncated export here."),
    before: z.number().optional(),
    after: z.number().optional(),
    delta_pct: NumberFigure,
  })).optional(),
  inserted: z.number().int().optional().describe("Transactions added. Present once COMMITTED."),
  existing: z.number().int().optional().describe("Rows that were already there. Present once COMMITTED."),
  warnings: z.array(z.string()).optional(),
  message: z.string().optional(),
});

type WireStaged = {
  id: string; file_name: string; source: { id: string; name: string }; expires_at: string; created_at: string;
  preview: {
    summary: {
      inserted: number; existing: number; internal: number; uncategorised: number; accounts: number;
      warnings: string[]; unknown: unknown[] | number;
    };
    accounts: { name: string; is_new: boolean }[];
    range: { from: string; to: string } | null;
    extends_history_to: string | null;
    holdings: {
      name: string; before: number | null; after: number | null; status: string;
      delta_pct: z.infer<typeof NumberFigure>;
    }[];
  };
};
type WireCommitted = {
  id: string; source: { id: string; name: string }; inserted: number; existing: number; warnings: string[]; message: string;
};

/** The shared handle plus what is specific to an import: the staged import and the file's hash. */
type Payload = HandlePayload & { sha: string; id: string };

function verify(token: string, handle: string, args: Record<string, unknown>, sha: string, now: number):
  { ok: true; payload: Payload } | { ok: false; why: string } {
  const v = verifyHandle<Payload>(token, handle, now);
  if (!v.ok) return v;
  if (v.payload.op !== OP) return { ok: false, why: "the confirmation is not one this tool issued" };
  if (v.payload.h !== argsHash(args)) return { ok: false, why: "the arguments differ from the ones that were previewed" };
  if (v.payload.sha !== sha) return { ok: false, why: "the file has changed since it was previewed" };
  return v;
}

export const importStatement = defineTool({
  name: OP,
  title: "Import a bank or broker statement from a local file",
  description:
    "Import a statement (a CSV or OFX export from a bank or broker) from a file on this computer. "
    + "A WRITE in two steps: call it with `path` (and optionally `source_id`, such as `ing`, to name the institution instead of letting Khipu detect it) "
    + "to stage the file and get a preview of what would be added; nothing is imported yet. Show the owner the preview, "
    + "and only if they agree call it again with the same arguments and `confirm` set to the returned `confirmation`. "
    + `A staged import expires after ${STAGED_FOR}. Importing only adds transactions: re-importing an overlapping statement adds nothing twice. `
    + "Needs the khipu.imports.write Permission.",
  permissions: ["khipu.imports.write"],
  inputSchema: z.object({
    path: z.string().min(1).describe("The statement file: absolute, or relative to the server's working directory."),
    source_id: z.string().min(1).optional().describe("The institution's id, such as `ing`. Omit to let Khipu detect it from the file."),
    confirm: z.string().optional().describe("The `confirmation` returned by the preview. Omit to preview; pass it, with the SAME other arguments, to commit."),
  }),
  outputSchema: z.object({
    status: z.enum(["PREVIEW", "COMMITTED"]).describe("PREVIEW imported nothing; COMMITTED is done and audited."),
    result: Result,
    confirmation: z.string().optional().describe("Pass as `confirm` to commit this exact staged import. Present on a PREVIEW only."),
    expires_at: z.string().optional().describe("When the staged import, and so the confirmation, stops working. Present on a PREVIEW only."),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  stdioOnly: true,
  async run(input, api) {
    const { path, source_id, confirm } = input as { path: string; source_id?: string; confirm?: string };
    const token = api.token;
    if (!token) return api.unconfigured ?? failure("KHIPU_TOKEN is not set.");

    const file = resolve(process.cwd(), path);
    let info;
    try { info = await stat(file); }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return failure(code === "ENOENT"
        ? `${file} does not exist. Give the absolute path of the statement file.`
        : `${file} cannot be read (${code ?? "unknown error"}).`);
    }
    if (!info.isFile()) return failure(`${file} is not a regular file. Give the path of the statement itself.`);
    if (info.size > MAX_STATEMENT_BYTES) {
      return failure(`${file} is ${(info.size / (1024 * 1024)).toFixed(1)} MB and the limit is 10 MB. Nothing was uploaded.`);
    }
    let bytes: Buffer;
    try { bytes = await readFile(file); }
    catch (e) { return failure(`${file} cannot be read (${(e as NodeJS.ErrnoException).code ?? "unknown error"}).`); }
    const sha = createHash("sha256").update(bytes).digest("hex");
    const args = { path: file, source_id };

    if (confirm !== undefined) {
      const v = verify(token, confirm, args, sha, api.now());
      if (!v.ok) {
        return failure(`Refused, nothing was imported: ${v.why}. Call ${OP} again without confirm to get a fresh preview.`);
      }
      const r = await api.request<WireCommitted>((c) => c.POST("/imports/{id}/commit", {
        params: { path: { id: v.payload.id }, header: { "Idempotency-Key": v.payload.k } },
      }));
      if (!r.ok) return r.result;
      const d = r.data;
      return success(
        {
          status: "COMMITTED",
          result: { source: d.source, import_id: d.id, inserted: d.inserted, existing: d.existing, warnings: d.warnings, message: d.message },
        },
        `Done: imported ${d.inserted} new transaction${d.inserted === 1 ? "" : "s"} from ${basename(file)} into ${d.source.name} (${d.existing} already there).`,
      );
    }

    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], basename(file)));
    if (source_id) form.set("source_id", source_id);
    const r = await api.request<WireStaged>((c) => c.POST("/imports", {
      params: { header: { "Idempotency-Key": randomUUID() } },
      // openapi-fetch types the multipart body as the schema; the serializer sends the real form.
      body: { file: "" },
      bodySerializer: () => form,
    }));
    if (!r.ok) return r.result;
    const s = r.data;
    const p = s.preview;
    // The Staged Import's lifetime as the API states it, counted on this server's clock, which is
    // the one that judges the handle.
    // Never longer than any other write's handle (EXPIRY_MS), whatever the staged import allows:
    // the API keeps an Idempotency-Key for 24 hours, so a handle must die well inside that.
    const exp = api.now() + Math.min(Date.parse(s.expires_at) - Date.parse(s.created_at), EXPIRY_MS);
    const payload: Payload = { v: 1, op: OP, h: argsHash(args), sha, id: s.id, k: randomUUID(), exp };
    const confirmation = signHandle(token, payload);
    const unknown = Array.isArray(p.summary.unknown) ? p.summary.unknown.length : p.summary.unknown;
    return success(
      {
        status: "PREVIEW",
        result: {
          source: s.source, file_name: s.file_name, import_id: s.id, sha256: sha,
          summary: {
            inserted: p.summary.inserted, existing: p.summary.existing, internal: p.summary.internal,
            uncategorised: p.summary.uncategorised, accounts: p.summary.accounts, warnings: p.summary.warnings,
            unknown_types: unknown,
          },
          accounts: p.accounts.map((a) => ({ name: a.name, is_new: a.is_new })),
          ...(p.range ? { range: p.range } : {}),
          ...(p.extends_history_to ? { extends_history_to: p.extends_history_to } : {}),
          holdings: p.holdings.map((h) => ({
            name: h.name, status: h.status, delta_pct: h.delta_pct,
            ...(h.before !== null ? { before: h.before } : {}), ...(h.after !== null ? { after: h.after } : {}),
          })),
        },
        confirmation,
        expires_at: new Date(exp).toISOString(),
      },
      `PREVIEW, nothing imported: ${basename(file)} is a ${s.source.name} statement that would add ${p.summary.inserted} transaction${p.summary.inserted === 1 ? "" : "s"} (${p.summary.existing} already there)`
      + `${p.range ? `, covering ${p.range.from} to ${p.range.to}` : ""}. It is staged for ${STAGED_FOR} and expires at ${new Date(exp).toISOString()}. `
      + `Show the owner this, and only if they agree call ${OP} again with the same arguments and confirm set to the confirmation.`,
    );
  },
});
