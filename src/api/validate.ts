/* ---------------------------------------------------------------------------
   REQUEST VALIDATION, FROM THE SPEC, AND RESPONSE VALIDATION FOR THE TESTS.

   One JSON Schema engine (Ajv, draft 2020-12 — what OpenAPI 3.1 schemas are) and
   two uses: the dispatcher validates every request before a handler runs, and
   the test harness validates every response before a test sees it. A request
   that breaks the contract never reaches an Operation, and a handler that
   answers outside the contract fails the suite instead of reaching an agent.

   WHY AJV AND NOT ZOD. The spec is the source and the types are generated from
   it. Zod schemas written beside it would be a third description of each payload,
   and the way they would drift is the way ADR-0009 exists to prevent.

   EVERY SCHEMA IS COMPILED AS `{ components, ...schema }`. A `$ref` in the spec
   is `#/components/schemas/X`, which Ajv resolves against the ROOT of whatever it
   compiles; carrying `components` along makes every reference resolve without
   rewriting the document or teaching Ajv about it.

   PARAMETERS ARE COERCED AND BODIES ARE NOT. A query string is text, so `limit=50`
   has to become 50 to be checked against `type: integer`; a JSON body already has
   its types, and coercing `"5"` to `5` there would accept a request the contract
   says is wrong. The two use separate Ajv instances for that reason.

   `strict: false` BECAUSE OPENAPI ANNOTATES: `example`, `x-*`, `discriminator`.
   An unknown keyword is documentation, not a typo. A typo in a KNOWN keyword is
   caught by the Spectral lint (`oas3-schema`), which is where it belongs.
--------------------------------------------------------------------------- */
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import {
  deref, type MediaTypes, type OpenApiDocument, type OperationObject, type ParameterObject,
  type PathItem, type Ref, type RequestBodyObject, type ResponseObject, type SchemaObject,
} from "./spec";
import type { Route } from "./router";

function engine(coerce: boolean): Ajv2020 {
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    coerceTypes: coerce ? "array" : false,
    useDefaults: coerce,
  });
  addFormats(ajv);
  /* The OpenAPI number formats Ajv has no built-in for. Without them `strict: false`
     would only log a warning per schema; declaring them states what they mean. */
  ajv.addFormat("int32", { type: "number", validate: (n: number) => Number.isInteger(n) && Math.abs(n) <= 2 ** 31 });
  ajv.addFormat("int64", { type: "number", validate: (n: number) => Number.isInteger(n) });
  ajv.addFormat("float", true);
  /* Zalando's money object: `decimal` is a number that may carry cents, `iso-4217` a currency code. */
  ajv.addFormat("decimal", true);
  ajv.addFormat("iso-4217", /^[A-Z]{3}$/);
  ajv.addFormat("double", true);
  return ajv;
}

export type Fault = { location: string; message: string };

/** Ajv's errors as `body.name`-style locations a client can act on. */
export function faults(prefix: string, errors: ErrorObject[] | null | undefined): Fault[] {
  return (errors ?? []).map((e) => {
    const missing = e.keyword === "required" ? `/${(e.params as { missingProperty: string }).missingProperty}` : "";
    const extra = e.keyword === "additionalProperties" ? `/${(e.params as { additionalProperty: string }).additionalProperty}` : "";
    const where = (e.instancePath + missing + extra).split("/").filter(Boolean).join(".");
    return {
      location: where ? `${prefix}.${where}` : prefix,
      message: e.keyword === "required" ? "is required"
        : e.keyword === "additionalProperties" ? "is not a known property" : e.message ?? "is invalid",
    };
  });
}

/** Parameters of a route: the path item's and the operation's, the latter winning. */
export function parametersOf(doc: OpenApiDocument, pathItem: PathItem, operation: OperationObject): ParameterObject[] {
  const byKey = new Map<string, ParameterObject>();
  for (const p of [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])]) {
    const param = deref<ParameterObject>(doc, p);
    byKey.set(`${param.in}:${param.name}`, param);
  }
  return [...byKey.values()];
}

export function requestBodyOf(doc: OpenApiDocument, operation: OperationObject): RequestBodyObject | undefined {
  return operation.requestBody ? deref<RequestBodyObject>(doc, operation.requestBody) : undefined;
}

export function responseOf(doc: OpenApiDocument, operation: OperationObject, status: number): ResponseObject | undefined {
  const raw = operation.responses[String(status)] ?? operation.responses.default;
  return raw ? deref<ResponseObject>(doc, raw as ResponseObject | Ref) : undefined;
}

/** `application/problem+json; charset=utf-8` -> `application/problem+json`. */
export const mediaTypeOf = (header: string | null): string => (header ?? "").split(";")[0]!.trim().toLowerCase();

export const isJsonMedia = (media: string): boolean => media === "application/json" || media.endsWith("+json");

export type Validators = ReturnType<typeof validators>;

export function validators(doc: OpenApiDocument) {
  const coercing = engine(true);
  const strict = engine(false);
  /* One cache per engine: the same schema object compiled by the coercing engine
     and by the strict one are different functions. */
  const compiled = new Map<Ajv2020, WeakMap<object, ValidateFunction>>([
    [coercing, new WeakMap()], [strict, new WeakMap()],
  ]);

  const compile = (ajv: Ajv2020, schema: SchemaObject): ValidateFunction => {
    const cache = compiled.get(ajv)!;
    let fn = cache.get(schema);
    if (!fn) {
      fn = ajv.compile({ components: doc.components, ...schema });
      cache.set(schema, fn);
    }
    return fn;
  };

  /** One schema per parameter location, assembled from the route's declared parameters. */
  const paramSchemas = new WeakMap<Route, Record<"query" | "path" | "header", SchemaObject>>();
  function paramSchemasOf(route: Route) {
    let found = paramSchemas.get(route);
    if (!found) {
      found = { query: {}, path: {}, header: {} };
      const params = parametersOf(doc, route.pathItem, route.operation);
      for (const where of ["query", "path", "header"] as const) {
        const mine = params.filter((p) => p.in === where);
        found[where] = {
          type: "object",
          properties: Object.fromEntries(mine.map((p) => [p.name, p.schema ?? {}])),
          required: mine.filter((p) => p.required || where === "path").map((p) => p.name),
          /* An unknown QUERY parameter is refused: a misspelt `limt=5` is otherwise
             a silently unfiltered response. Headers are open by nature. */
          additionalProperties: where !== "query",
        };
      }
      paramSchemas.set(route, found);
    }
    return found;
  }

  return {
    paramSchemasOf,
    /** Validate and coerce `values` against a parameter location; returns the coerced object. */
    params(route: Route, where: "query" | "path" | "header", values: Record<string, unknown>) {
      const fn = compile(coercing, paramSchemasOf(route)[where]);
      const copy = { ...values };
      const ok = fn(copy);
      return { ok: !!ok, value: copy, faults: ok ? [] : faults(where, fn.errors) };
    },
    body(schema: SchemaObject, value: unknown) {
      const fn = compile(strict, schema);
      const ok = fn(value);
      return { ok: !!ok, faults: ok ? [] : faults("body", fn.errors) };
    },
    /** For the harness: a response body against the schema of its declared media type. */
    response(content: MediaTypes, media: string, value: unknown) {
      const schema = content[media]?.schema;
      if (!schema) return { ok: true, faults: [] as Fault[] };
      const fn = compile(strict, schema);
      const ok = fn(value);
      return { ok: !!ok, faults: ok ? [] : faults("response", fn.errors) };
    },
  };
}
