/* ---------------------------------------------------------------------------
   ERRORS ARE RESULTS, NOT PROTOCOL FAULTS (ADR-0012).

   A Problem from the API becomes an `isError` tool result, so the model can read it,
   correct itself or tell the owner what to grant. It carries the problem's title and
   detail, and on a 403 the Permission the token lacks (the API's `required_permission`
   field; `detail` is parsed only as a fallback).
   A 400 lists the API's `errors`, one line each as `location: message`: its `detail` is
   only a count ("1 problem with the request"), which tells a model that it was wrong but
   not which argument, so it could only guess again.
   A 401 adds the one thing the model cannot know: the token comes from the server's
   environment, so the owner has to fix `KHIPU_TOKEN`.

   Every tool declares an outputSchema, and a client validates `structuredContent`
   against it for a success; an error result therefore carries text only.
--------------------------------------------------------------------------- */
import type { CallToolResult } from "@modelcontextprotocol/server";

export const failure = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** A Permission as the API spells it: `khipu.read`, `khipu.accounts.write`. */
const isPermission = (word: string) => /^khipu(\.[a-z_]+)+$/.test(word);

/** The Permissions a 403's `detail` names, in order, without punctuation around them. */
export function permissionsNamed(detail: string): string[] {
  const words = detail.split(/[\s,;:()"'`]+/).map((w) => w.replace(/\.+$/, ""));
  return [...new Set(words.filter(isPermission))];
}

export function problemResult(status: number, body: unknown): CallToolResult {
  const p = (body && typeof body === "object" ? body : {}) as {
    title?: unknown; detail?: unknown; required_permission?: unknown; errors?: unknown;
  };
  const title = typeof p.title === "string" && p.title ? p.title : `HTTP ${status}`;
  const detail = typeof p.detail === "string" ? p.detail : "";
  const lines = [`Khipu refused the request (${status} ${title})${detail ? `: ${detail}` : "."}`];
  for (const e of Array.isArray(p.errors) ? p.errors : []) {
    const { location, message } = (e ?? {}) as { location?: unknown; message?: unknown };
    if (typeof message === "string" && message) lines.push(`- ${typeof location === "string" && location ? `${location}: ` : ""}${message}`);
  }
  if (status === 401) {
    lines.push("KHIPU_TOKEN is missing, invalid, expired or revoked. Ask the owner to create a new Personal Access Token and set KHIPU_TOKEN.");
  }
  if (status === 403) {
    /* The structured field first (khipu-private#270); parsing `detail` stays only for an API that predates it. */
    const missing = typeof p.required_permission === "string" && p.required_permission
      ? [p.required_permission]
      : permissionsNamed(detail);
    lines.push(missing.length
      ? `Missing permission: ${missing.join(", ")}. Ask the owner to grant it to the token.`
      : "The token lacks a Permission this needs. Ask the owner to grant it.");
  }
  return failure(lines.join("\n"));
}
