/* ---------------------------------------------------------------------------
   `whoami` (khipu-private#270): mirrors `GET /token`. It tells the agent which token it holds, so
   it can say what it may do and what to ask the owner to grant, instead of finding
   out by being refused. Needs no Permission: a token may always describe itself.

   NO NULLS: an Auth0 access token has no name, so `name` is ABSENT then, never null.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { defineTool, success } from "../tool.js";

export const Whoami = z.object({
  kind: z.enum(["PAT", "AUTH0_TOKEN"]),
  name: z.string().optional(),
  permissions: z.array(z.string()),
  expires_at: z.string(),
});

export const whoami = defineTool({
  name: "whoami",
  title: "Who am I",
  description:
    "The token this server is using: its name (a Personal Access Token only), its kind, the Permissions it holds and when it expires. "
    + "Only the tools those Permissions allow are listed, so use this to explain what is missing before asking the owner to grant it. "
    + "`khipu.read` covers every read Permission. Never reveals the secret.",
  permissions: [],
  inputSchema: z.object({}),
  outputSchema: Whoami,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.caller();
    if (!r.ok) return r.result;
    const t = r.data;
    const label = t.name ? `Token "${t.name}"` : "An Auth0 token";
    return success(
      { kind: t.kind, ...(t.name ? { name: t.name } : {}), permissions: t.permissions, expires_at: t.expires_at },
      `${label} (${t.kind}) holds ${t.permissions.join(", ") || "no Permissions"} and expires ${t.expires_at}.`,
    );
  },
});
