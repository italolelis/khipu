/* ---------------------------------------------------------------------------
   THE SPEC, READ ONCE, AND THE SHAPES OF ITS PARTS. ADR-0009.

   `api/openapi.yaml` is the only description of the API. The dispatcher routes
   from it and validates against it, and the test harness validates responses
   against it, so all three read it through this module and none of them keeps
   a copy of a path or a schema.

   IT IS READ FROM THE WORKING DIRECTORY AT RUN TIME, with the same
   `turbopackIgnore` comment as `src/storage/sql.ts`, for the same reason: a
   `readFileSync` whose path Turbopack cannot evaluate makes it trace the whole
   project into the route. Which leaves the file traced by nothing, so
   `next.config.ts` names it in `outputFileTracingIncludes`; without that entry
   the image has the dispatcher and no spec, and every request fails on the first
   call, only in the image. `spec-pipeline.test.ts` asserts the entry exists.

   The types below are the SMALL subset of OpenAPI the dispatcher reads, written
   by hand. The generated `openapi.ts` types describe the API's payloads; they
   cannot describe the document itself, and pulling in a full OpenAPI type
   package to say "an operation has an `operationId`" is a dependency for nothing.
--------------------------------------------------------------------------- */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export const SPEC_FILE = "api/openapi.yaml";

export const METHODS = ["get", "put", "post", "delete", "patch"] as const;
export type Method = (typeof METHODS)[number];

export type SchemaObject = Record<string, unknown>;
export type Ref = { $ref: string };

export type ParameterObject = {
  name: string;
  in: "query" | "path" | "header" | "cookie";
  required?: boolean;
  schema?: SchemaObject;
};
export type MediaTypes = Record<string, { schema?: SchemaObject }>;
export type RequestBodyObject = { required?: boolean; content: MediaTypes };
export type ResponseObject = { description?: string; content?: MediaTypes };

export type OperationObject = {
  operationId: string;
  description?: string;
  /** What a client can do once this operation exists; see `capabilitiesOf`. */
  "x-capability"?: string;
  /** `[]` is the only way an operation is public; see `dispatch.ts`. */
  security?: unknown[];
  parameters?: (ParameterObject | Ref)[];
  requestBody?: RequestBodyObject | Ref;
  responses: Record<string, ResponseObject | Ref>;
};

export type PathItem = { parameters?: (ParameterObject | Ref)[] }
  & Partial<Record<Method, OperationObject>>;

export type OpenApiDocument = {
  openapi: string;
  info: { title: string; version: string };
  servers?: { url: string }[];
  paths: Record<string, PathItem>;
  components?: {
    schemas?: Record<string, SchemaObject>;
    responses?: Record<string, ResponseObject>;
    parameters?: Record<string, ParameterObject>;
    requestBodies?: Record<string, RequestBodyObject>;
    securitySchemes?: Record<string, { "x-capability"?: string }>;
  };
};

/** Follow a local `#/a/b/c` reference. Anything else is a spec this dispatcher cannot read. */
export function deref<T extends object>(doc: OpenApiDocument, node: T | Ref): T {
  let current: unknown = node;
  const seen = new Set<string>();
  while (current && typeof current === "object" && "$ref" in current) {
    const ref = (current as Ref).$ref;
    if (!ref.startsWith("#/")) throw new Error(`Only local $ref is supported, got ${ref}.`);
    if (seen.has(ref)) throw new Error(`$ref cycle through ${ref}.`);
    seen.add(ref);
    let target: unknown = doc;
    for (const part of ref.slice(2).split("/")) {
      const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
      target = (target as Record<string, unknown> | undefined)?.[key];
    }
    if (target === undefined) throw new Error(`$ref ${ref} points at nothing.`);
    current = target;
  }
  return current as T;
}

let cached: { text: string; document: OpenApiDocument } | undefined;

function read() {
  if (!cached) {
    const text = readFileSync(/* turbopackIgnore: true */ join(process.cwd(), "api", "openapi.yaml"), "utf8");
    cached = { text, document: parse(text) as OpenApiDocument };
  }
  return cached;
}

/** The raw YAML, byte for byte, which is what `/api/openapi.yaml` serves. */
export const specText = (): string => read().text;

/** The parsed document. Treat it as read-only. */
export const loadSpec = (): OpenApiDocument => read().document;

/**
 * What this server can do for a client, as `GET /api/` announces it.
 *
 * READ OFF WHAT THE SPEC DESCRIBES, not configured. Whoever builds what a client
 * needs marks it `x-capability: <name>`: on the operation, or, for a sign-in flow
 * whose routes are outside `/api` (ADR-0045), on its security scheme. An operation
 * has a handler or the build fails (`satisfies Handlers`); `root.test.ts` ties
 * each name ADR-0045 gives to its route or operation, both ways.
 */
export function capabilitiesOf(doc: OpenApiDocument): string[] {
  const operations = Object.values(doc.paths).flatMap((item) => METHODS.map((method) => item[method]));
  const names = [...operations, ...Object.values(doc.components?.securitySchemes ?? {})]
    .map((marked) => marked?.["x-capability"])
    .filter((name) => name !== undefined);
  return [...new Set(names)].sort();
}
