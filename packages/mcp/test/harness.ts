/* ---------------------------------------------------------------------------
   THE IN-PROCESS MCP HARNESS. EVERY MCP TOOL TEST GOES THROUGH `startMcp`.

   It wires the whole chain a real agent would use, minus the two network hops:

       SDK client ─in-memory pair─> McpServer ─API client─> catch-all route handler
                                                              └─> the throwaway store

   The API client's `fetch` IS the catch-all route's exported handler (ADR-0012), so
   a tool test exercises the real dispatcher, authentication, Permissions and audit
   without a server. Every request the tool makes is also checked against
   `api/openapi.yaml` by the API harness's conformance check, so a tool cannot pass
   by talking to the API in a way the contract forbids.

   `callTool` REFUSES TO RETURN A RESULT THAT LIES. A successful result's
   `structuredContent` is validated against the outputSchema the server itself
   advertised in `tools/list`, and walked for nulls, NaN and a WITHHELD figure with no
   reason: the same guard every API figure endpoint's test uses. A tool whose result
   drifts from its schema fails here, not in an agent's parser.

   THIS FILE LIVES OUTSIDE `packages/mcp/src` ON PURPOSE. It imports application code
   (the route, the token Operation, the store), which the package itself may never do;
   `no-application-imports.test.ts` scans `src/` only.

   REUSE. A later ticket writes:
       const mcp = await startMcp({ permissions: ["khipu.accounts.read"] });
       const r = await mcp.callTool("get_net_worth");
   and seeds data through `mcp.scope.store`.
--------------------------------------------------------------------------- */
import { randomUUID } from "node:crypto";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { catchAll, conformance } from "@/api/__tests__/harness";
import { assertNoHoles } from "@/api/__tests__/figure-guard";
import { scopeFor } from "@/lib/scope";
import { sessionContext, type Permission } from "@/services/operation";
import { createToken } from "@/services/tokens";
import { createApiClient } from "../src/api.js";
import { createServer, type ServerMode } from "../src/server.js";
import type { ToolDefinition } from "../src/tool.js";
import { TOOLS } from "../src/tools/index.js";

export type McpHarnessOptions = {
  /** Permissions the minted token carries. Default: `khipu.read`. */
  permissions?: Permission[];
  /** Present this instead of a minted token (`""` is sent as no token at all). */
  token?: string;
  /** Serve these tools instead of the shipped list, e.g. to add a write-annotated one. */
  tools?: readonly ToolDefinition[];
  /** How long the API client keeps `GET /token`, in ms. Default: the shipped TTL. */
  callerTtlMs?: number;
  /** Reuse this owner (same store, same audit log) and mint ANOTHER token for it. */
  scope?: ReturnType<typeof scopeFor>;
  /** Which transport the server pretends to be on. Default `stdio`; `http` hides tools that read local files. */
  mode?: ServerMode;
};

/**
 * Every shipped tool with its declared Permissions cleared, so it is LISTED to any token
 * and a call reaches the API, which refuses it. Use it to test the refusal itself (the
 * gate behind the filtered list); a normal test wants the filtered list.
 */
export const unfilteredTools = (): ToolDefinition[] => TOOLS.map((t) => ({ ...t, permissions: [] }));

export type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

export type McpHarness = {
  client: Client;
  /** The token owner's scope: seed the throwaway store through `scope.store`. */
  scope: ReturnType<typeof scopeFor>;
  token: string;
  /** The minted token's id: what an audit row's `actorId` names. */
  tokenId: string;
  /** Move the server's clock forward, to expire a confirmation handle without waiting. */
  advance(ms: number): void;
  /** Every API request the tools made, in order, as `"GET /api/net-worth"`. */
  requests: string[];
  /** Every wait a tool asked for (ms), in order: what a bounded poll did. */
  sleeps: number[];
  /** Call a tool; a successful result is validated against its outputSchema first. */
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
};

const ajv = addFormats(new Ajv({ strict: false, allErrors: true }));

export async function startMcp(options: McpHarnessOptions = {}): Promise<McpHarness> {
  const scope = options.scope ?? scopeFor(randomUUID());
  if (!options.scope) await scope.store.users.ensure({ email: `mcp-${scope.userId}@example.invalid` });
  const created = await createToken(sessionContext(scope), { signIn: { auth: "off" },
    name: "mcp-test", permissions: options.permissions ?? ["khipu.read"],
  });
  const token = options.token ?? created.secret;

  const requests: string[] = [];
  const check = conformance();
  const viaRoute = async (request: Request): Promise<Response> => {
    const response = await catchAll(request.method)(request.clone());
    await check(request, response);
    requests.push(`${request.method} ${new URL(request.url).pathname}`);
    return response;
  };

  let skew = 0;
  const sleeps: number[] = [];
  const api = createApiClient({
    url: "http://khipu.test", token: token || undefined, fetch: viaRoute,
    now: () => Date.now() + skew, callerTtlMs: options.callerTtlMs,
    // A poll's wait moves the server's clock by the full wait but takes 10 real ms, so a bounded
    // wait is instant and a background job (a stub on a 5 ms timer) still gets to run.
    sleep: async (ms) => { skew += ms; sleeps.push(ms); await new Promise((r) => setTimeout(r, 10)); },
  });
  const server = await createServer({ api, mode: options.mode, tools: options.tools });
  const client = new Client({ name: "khipu-mcp-test", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

  const outputSchemas = new Map<string, object | undefined>();
  for (const tool of (await client.listTools()).tools) outputSchemas.set(tool.name, tool.outputSchema);

  return {
    client, scope, token, tokenId: created.id, requests, sleeps,
    advance(ms) { skew += ms; },
    async callTool(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      if (!result.isError) {
        const schema = outputSchemas.get(name);
        if (!schema) throw new Error(`${name} advertises no outputSchema`);
        if (!ajv.validate(schema, result.structuredContent)) {
          throw new Error(`${name} result does not match its outputSchema: ${ajv.errorsText(ajv.errors)}`);
        }
        assertNoHoles(result.structuredContent, `${name} structuredContent`);
      }
      return result;
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

/** The text of a result's first content block. */
export const textOf = (result: ToolResult): string => {
  const block = (result.content as { type: string; text?: string }[])[0];
  return block?.type === "text" ? block.text ?? "" : "";
};
