/* ---------------------------------------------------------------------------
   EVERY WRITE IS DRY-RUN FIRST, THEN CONFIRMED (ADR-0012). Every write tool is made
   with `defineWriteTool`, and this file is the one place the mechanism lives.

   THE TWO CALLS.
     1. Without `confirm`: the API is called with `dry_run=true`. Nothing is stored or
        audited. The tool returns the preview, a `confirmation` handle and a one-line
        summary telling the agent to show the owner what would change and, if they
        agree, call the SAME tool again with `confirm`.
     2. With `confirm`: the handle is verified, then the API is called for real with the
        handle's Idempotency-Key. A second confirm of the same handle sends the same
        key, so the API replays the first answer and writes nothing: the guarantee is
        the API's, not a table of used handles here, because HTTP mode is stateless.

   THE HANDLE IS SELF-CONTAINED: `base64url(json{v, op, h, k, exp}) "." base64url(hmac)`.
     op   the tool's name: a handle for one tool cannot confirm another;
     h    SHA-256 of the canonicalised arguments WITHOUT `confirm` (sorted keys, so
          member order never matters): change any argument and the handle is void;
     k    a random Idempotency-Key, minted at the dry run;
     exp  epoch milliseconds, EXPIRY_MS after the dry run.
   The HMAC-SHA256 is keyed by a key DERIVED from the CALLER'S TOKEN with HKDF-SHA256
   (info `khipu-mcp-confirm-v1`), never the raw token: the secret that authenticates to
   the API is not also the MAC key, and a future second use of the token cannot collide
   with this one. (`api.token`; stdio reads it from the environment and HTTP mode builds
   one Api per request from that request's token.) A handle therefore only works for the
   token that earned it; the token itself never appears in it. Compared in constant time.
   The clock is `api.now()` so tests can expire a handle without waiting.

   `signHandle` and `verifyHandle` are the ONE signing primitive: `import_statement`
   (which cannot use `defineWriteTool`, see its header) signs its handle through them too,
   adding its own fields to the payload and checking them after. Every handle lives at most
   EXPIRY_MS, which is shorter than the API's 24-hour Idempotency-Key retention, so a
   confirmed handle can never outlive the key that makes its replay a no-op: a handle
   cannot write twice.

   WHAT THE HANDLE IS NOT: authorisation. The API still checks the Permission on both
   calls; the handle only proves the agent is committing what it previewed.

   INVALID INPUT is an `isError` result, never a protocol fault: the arguments are
   parsed here, with the tool's own schema, and the SDK is handed a permissive one
   (see `registerTool`).
--------------------------------------------------------------------------- */
import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { Api, Outcome } from "./api.js";
import { failure } from "./errors.js";
import { defineTool, success, type Permission, type ToolAnnotations } from "./tool.js";

/** How long a preview may be confirmed. Long enough to ask a person, short enough to be stale. */
export const EXPIRY_MS = 10 * 60 * 1000;

/** What every handle carries; a tool may add fields (import_statement adds the file's hash). */
export type HandlePayload = { v: 1; op: string; h: string; k: string; exp: number };

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** JSON with sorted keys and no `undefined`, so equal arguments always hash equally. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** SHA-256 of the canonical arguments, `confirm` excluded. */
export const argsHash = (args: Record<string, unknown>) => {
  const { confirm: _confirm, ...rest } = args;
  return createHash("sha256").update(canonical(rest)).digest("base64url");
};

/** The MAC key: HKDF-SHA256 of the token, so the API credential is never itself the key. */
const macKey = (token: string) => Buffer.from(hkdfSync("sha256", token, "", "khipu-mcp-confirm-v1", 32));
const sign = (token: string, body: string) => createHmac("sha256", macKey(token)).update(body).digest();

/** `base64url(json payload) "." base64url(hmac)`, keyed by this token. */
export function signHandle(token: string, payload: HandlePayload): string {
  const body = b64(JSON.stringify(payload));
  return `${body}.${b64(sign(token, body))}`;
}

/** The payload if the handle was signed with this token, is well-formed and has not expired;
   else why not. Whether it is for THIS tool and THESE arguments is the caller's to check. */
export function verifyHandle<P extends HandlePayload = HandlePayload>(
  token: string, handle: string, now: number,
): { ok: true; payload: P } | { ok: false; why: string } {
  const [body, mac, extra] = handle.split(".");
  const bad = (why: string) => ({ ok: false as const, why });
  if (!body || !mac || extra !== undefined) return bad("the confirmation is not one this tool issued");
  const given = Buffer.from(mac, "base64url");
  const expected = sign(token, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return bad("the confirmation was not issued to this token, or was altered");
  }
  let payload: P;
  try { payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as P; }
  catch { return bad("the confirmation is not one this tool issued"); }
  if (payload.v !== 1 || typeof payload.exp !== "number") return bad("the confirmation is not one this tool issued");
  if (now > payload.exp) return bad("the confirmation has expired");
  return { ok: true, payload };
}

export function issueHandle(token: string, op: string, args: Record<string, unknown>, now: number) {
  const payload: HandlePayload = { v: 1, op, h: argsHash(args), k: randomUUID(), exp: now + EXPIRY_MS };
  return { handle: signHandle(token, payload), payload };
}

export type WriteCall = {
  dryRun: boolean;
  /** Send as `Idempotency-Key` on a confirmed write; absent on a dry run, which ignores it. */
  idempotencyKey: string | undefined;
};

export type WriteToolDefinition<I extends z.ZodObject, O extends z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  /** EVERY Permission the write needs (e.g. `khipu.rules.write`); decides who is shown the tool, see `ToolDefinition.permissions`. */
  permissions: Permission[];
  /** The operation's own arguments. `confirm` is added for you; do not declare it. */
  inputSchema: I;
  /** What the operation answers (the committed or previewed result), without nulls. */
  resultSchema: O;
  /** `readOnlyHint` is always false and `openWorldHint` always false; the other two are yours to decide. */
  annotations: Pick<ToolAnnotations, "destructiveHint" | "idempotentHint">;
  /** Make the API call, `dry_run` and Idempotency-Key as `write` says, and project the answer to `resultSchema`. */
  send(args: z.infer<I>, api: Api, write: WriteCall): Promise<Outcome<z.infer<O>>>;
  /** One line saying what the write does (or did), no trailing instruction: it is added for you. */
  summarise(result: z.infer<O>, args: z.infer<I>): string;
};

export const Confirm = z.string().optional().describe(
  "The `confirmation` returned by this tool's preview. Omit it to preview; pass it, with the SAME other arguments, to commit.",
);

export function defineWriteTool<I extends z.ZodObject, O extends z.ZodObject>(def: WriteToolDefinition<I, O>) {
  const output = z.object({
    status: z.enum(["PREVIEW", "COMMITTED"]).describe("PREVIEW changed nothing; COMMITTED is done and audited."),
    result: def.resultSchema,
    confirmation: z.string().optional().describe("Pass as `confirm` to commit this exact preview. Present on a PREVIEW only."),
    expires_at: z.string().optional().describe("When the confirmation stops working. Present on a PREVIEW only."),
  });
  return defineTool({
    name: def.name,
    title: def.title,
    description: `${def.description} A WRITE: call it first without \`confirm\` to preview (nothing is changed), show the owner the preview, and only on their agreement call it again with the returned \`confirmation\` and identical other arguments.`,
    permissions: def.permissions,
    inputSchema: def.inputSchema.extend({ confirm: Confirm }),
    outputSchema: output,
    annotations: { readOnlyHint: false, openWorldHint: false, ...def.annotations },
    async run(input, api): Promise<CallToolResult> {
      const { confirm, ...args } = input as Record<string, unknown> & { confirm?: string };
      const token = api.token;
      if (!token) return api.unconfigured ?? failure("KHIPU_TOKEN is not set.");
      const typed = args as z.infer<I>;

      if (confirm === undefined) {
        const r = await def.send(typed, api, { dryRun: true, idempotencyKey: undefined });
        if (!r.ok) return r.result;
        const { handle, payload } = issueHandle(token, def.name, args, api.now());
        const expires = new Date(payload.exp).toISOString();
        return success(
          { status: "PREVIEW", result: r.data, confirmation: handle, expires_at: expires },
          `PREVIEW, nothing changed: ${def.summarise(r.data, typed)} Show the owner this, and only if they agree call ${def.name} again with the same arguments and confirm set to the confirmation (valid until ${expires}).`,
        );
      }

      const v = verifyHandle(token, confirm, api.now());
      const why = !v.ok ? v.why
        : v.payload.op !== def.name ? `the confirmation belongs to ${v.payload.op}, not ${def.name}`
        : v.payload.h !== argsHash(args) ? "the arguments differ from the ones that were previewed"
        : undefined;
      if (!v.ok || why) {
        return failure(`Refused, nothing was written: ${why}. Call ${def.name} again without confirm to get a fresh preview.`);
      }
      const r = await def.send(typed, api, { dryRun: false, idempotencyKey: v.payload.k });
      if (!r.ok) return r.result;
      return success({ status: "COMMITTED", result: r.data }, `Done: ${def.summarise(r.data, typed)}`);
    },
  });
}
