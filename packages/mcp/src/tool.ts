/* ---------------------------------------------------------------------------
   HOW A TOOL IS DEFINED, so that every one is the same shape (ADR-0012).

   `defineTool` makes the safety rules a type rather than a convention:
     - all four annotations are REQUIRED, because the protocol's defaults are
       destructive=true and openWorld=true, which is wrong for nearly everything here;
     - `outputSchema` is required, so a result always says what it carries;
     - `run` returns a `CallToolResult`, and `success` builds the one a tool should:
       `structuredContent` plus a one-line text summary, because a client may show only
       the text.
   `registerTool` additionally turns anything a tool throws into an `isError` result,
   so one bug is an answer the model can read rather than a dropped connection.
--------------------------------------------------------------------------- */
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod/v4";
import type { Api } from "./api.js";
import { failure } from "./errors.js";

export type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  /** False for every Khipu tool: it only talks to the owner's own instance. */
  openWorldHint: boolean;
};

/** A Permission as the API spells it: `khipu.read`, `khipu.accounts.write`. */
export type Permission = `khipu.${string}`;

export type ToolDefinition<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> = {
  /**
   * EVERY Permission the tool needs, all of them. The server lists the tool only to a
   * token that holds each (`khipu.read` covers every `.read`), so a read-only token never
   * sees a write tool. `[]` means authentication alone is enough (`whoami`). Declared
   * beside the tool, not derived from the API, so a tool cannot appear by omission.
   */
  permissions: Permission[];
  /** `snake_case`, a verb first: `get_net_worth`, `search_transactions`. */
  name: string;
  title: string;
  description: string;
  inputSchema: I;
  outputSchema: O;
  annotations: ToolAnnotations;
  /** Reads the host's files, so it is listed on stdio only (see `ServerMode`). */
  stdioOnly?: boolean;
  run(args: z.infer<I>, api: Api): Promise<CallToolResult>;
};

export const defineTool = <I extends z.ZodObject, O extends z.ZodObject>(tool: ToolDefinition<I, O>) =>
  tool as unknown as ToolDefinition;

/** A successful result: the figures as structuredContent and a ONE-LINE summary as text. */
export function success(structured: Record<string, unknown>, summary: string): CallToolResult {
  return { content: [{ type: "text", text: summary.replace(/\s*\n\s*/g, " ") }], structuredContent: structured };
}

export function registerTool(server: McpServer, tool: ToolDefinition, api: Api): void {
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      annotations: tool.annotations,
    },
    async (args: unknown): Promise<CallToolResult> => {
      try {
        return await tool.run(args as never, api);
      } catch (e) {
        return failure(`${tool.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  );
}
