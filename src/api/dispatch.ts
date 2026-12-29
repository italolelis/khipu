/* ---------------------------------------------------------------------------
   THE DISPATCHER: A `Request` IN, A `Response` OUT, AND THE SPEC IN BETWEEN.
   ADR-0009, ADR-0010.

   One function, in this order, and the order is the design:

     1. ROUTE    match method + path against the spec. No match is a Problem.
     2. AUTH     `authenticate()` for every operation not marked `security: []`.
                 BEFORE validation, so a caller with no credential learns nothing
                 about what a valid request looks like, and before the handler,
                 so no handler can forget it.
     3. VALIDATE path, query, headers and body against the operation's schemas.
                 A request that breaks the contract never reaches a handler.
     4. HANDLE   call the handler registered under the operation's `operationId`.
     5. RENDER   the reply, or the Problem a thrown error maps to.

   `operationId` IS THE OPERATION'S NAME (src/services): `createAccount` in the
   Service, `createAccount` in the spec, `createAccount` in the audit log, and the
   handler map's key. There is no mapping between them to get wrong.

   THE HANDLER MAP IS A PARAMETER, TYPED LOOSELY HERE AND STRICTLY WHERE IT IS
   WRITTEN. `handlers/index.ts` declares `satisfies Handlers`, which is where a
   missing handler is a compile error. This function takes `Record<string,
   AnyHandler>` so a test can hand it a deliberately broken map or a mutated spec
   and prove the checks fire; it is not a second place to get the types wrong.
   A map that nevertheless lacks a key (only a test can do that) is a 500
   `internal-error`, not a crash, and it says which operation.

   ERRORS BECOME PROBLEMS HERE AND ONLY HERE:
     ApiProblem        -> itself (a body over its limit is `payload-too-large`, 413)
     PermissionDenied  -> 403 `forbidden`
     OperationNotFound -> 404 `not-found` (an id that is not the caller's reads like one that is not there)
     InvalidMonthRange -> 400 `invalid-request`
     OperationRefused  -> 422 `refused`   (the Service declined; `detail` says why)
     JobBusy           -> 409 `already-running` (a client that sees it polls the job it has; mapped
                          ONCE here, because seven handlers each copied the same catch and an
                          eighth that forgot would answer 500 for a retry)
     IdempotencyKeyReused -> 422 `idempotency-key-reused`
     IdempotencyInFlight  -> 409 `idempotency-in-flight`
     anything else     -> 500 `internal-error`, logged, WITHOUT the cause: an
                          exception message can name a table, a path or a figure.
--------------------------------------------------------------------------- */
import { JobBusy } from "@/services/jobs";
import {
  IdempotencyInFlight, IdempotencyKeyReused, OperationNotFound, OperationRefused, PermissionDenied,
} from "@/services/operation";
import { authenticate as defaultAuthenticate, isPublic, type Authenticate } from "./authenticate";
import { InvalidMonthRange } from "@/lib/month-range";
import { MAX_UPLOAD_BODY_BYTES } from "@/lib/sources/upload-limit";
import { MAX_JSON_BODY_BYTES, readBody } from "./body";
import { ApiProblem, BASE_HEADERS, problemResponse } from "./problem";
import { buildRouter, type Route, type Router } from "./router";
import type { OpenApiDocument } from "./spec";
import {
  isJsonMedia, mediaTypeOf, parametersOf, requestBodyOf, responseOf, validators, type Fault, type Validators,
} from "./validate";

/** A handler as the dispatcher sees it; the precise type is `Handler<K>` in handler-types.ts. */
// `any` is justified: the strict per-operation type lives where the map is written.
export type AnyHandler = (args: any) => Promise<{ status: number; body?: unknown; headers?: Record<string, string> }>;

/* THE API'S BASE PATH FOR ONE REQUEST, from the router that matched it. `Location`
   and `result_href` are paths on the host the request came to, and used to be
   rebuilt by stripping a hand-kept list of resource names off the request's path,
   so a new job-starting resource that missed the list answered a `Location` that
   pointed nowhere, in production, with every test green. The router already knows
   where `/jobs` lives (`servers[0].url`), so the base is recorded here and a path
   list cannot go stale. */
const bases = new WeakMap<Request, string>();
export const apiBaseOf = (request: Request): string => bases.get(request) ?? "";

export type Dispatcher = {
  (request: Request): Promise<Response>;
  readonly router: Router;
  readonly validators: Validators;
};

export type DispatcherOptions = {
  spec: OpenApiDocument;
  handlers: Record<string, AnyHandler>;
  /** Defaults to the one that refuses; khipu-private#240 supplies the real one. */
  authenticate?: Authenticate;
};

export function createDispatcher(options: DispatcherOptions): Dispatcher {
  const { spec, handlers } = options;
  const authenticate = options.authenticate ?? defaultAuthenticate;
  const router = buildRouter(spec);
  const valid = validators(spec);

  async function run(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const found = router.match(request.method, url.pathname);

    if (found.kind === "not-found") {
      throw new ApiProblem("not-found", `There is nothing at ${url.pathname}.`);
    }
    if (found.kind === "method-not-allowed") {
      const allow = found.allow.map((m) => m.toUpperCase()).join(", ");
      throw new ApiProblem("method-not-allowed", `${request.method} is not allowed here; try ${allow}.`,
        { headers: { allow } });
    }

    const { route, params } = found;
    bases.set(request, router.basePath);
    const ctx = isPublic(route) ? null : await authenticate(request, route);

    const args = await validate(route, request, url, params);
    const handler = handlers[route.operationId];
    if (!handler) throw new Error(`No handler is registered for ${route.operationId}.`);

    const reply = await handler({ request, ctx, ...args });
    return render(route, reply);
  }

  async function validate(route: Route, request: Request, url: URL, pathParams: Record<string, string>) {
    const declared = parametersOf(spec, route.pathItem, route.operation);
    const problems: Fault[] = [];

    const queryNames = new Set(declared.filter((p) => p.in === "query").map((p) => p.name));
    const rawQuery: Record<string, unknown> = {};
    for (const key of new Set(url.searchParams.keys())) {
      const values = url.searchParams.getAll(key);
      const declaredParam = declared.find((p) => p.in === "query" && p.name === key);
      const wantsArray = (declaredParam?.schema as { type?: unknown } | undefined)?.type === "array";
      /* A repeated scalar is ambiguous: which one did the caller mean? Refuse
         rather than pick, since picking is how a filter gets silently ignored. */
      if (values.length > 1 && !wantsArray && queryNames.has(key)) {
        problems.push({ location: `query.${key}`, message: "was given more than once" });
        continue;
      }
      rawQuery[key] = wantsArray ? values : values[0];
    }

    const rawHeaders: Record<string, unknown> = {};
    for (const p of declared.filter((d) => d.in === "header")) {
      const v = request.headers.get(p.name);
      if (v !== null) rawHeaders[p.name] = v;
    }

    const path = valid.params(route, "path", pathParams);
    const query = valid.params(route, "query", rawQuery);
    const headers = valid.params(route, "header", rawHeaders);
    problems.push(...path.faults, ...query.faults, ...headers.faults);

    let body: unknown;
    const declaredBody = requestBodyOf(spec, route.operation);
    const declaredMedia = declaredBody ? Object.keys(declaredBody.content) : [];
    if (declaredBody && mediaTypeOf(request.headers.get("content-type")) === "multipart/form-data"
        && declaredMedia.includes("multipart/form-data")) {
      /* A MULTIPART BODY (an uploaded Statement, khipu-private#249) IS A FORM, NOT TEXT. Fields
         become properties; a file becomes the `File` itself, which the handler gets,
         while the schema is checked against a copy where it is its file name — the
         schema says `format: binary`, and a string is what that validates as. */
      /* READ THROUGH A LIMIT, then parsed: `formData()` alone buffers a body of any size before
         anything of ours runs (src/api/body.ts). The read is outside the try below so that the
         413 is not reported as a malformed form. */
      const bytes = await readBody(request, MAX_UPLOAD_BODY_BYTES);
      let form: FormData;
      try {
        form = await new Response(bytes, {
          headers: { "content-type": request.headers.get("content-type") ?? "" },
        }).formData();
      } catch {
        throw new ApiProblem("invalid-request", "The body is not valid multipart/form-data.",
          { errors: [{ location: "body", message: "is not valid multipart/form-data" }] });
      }
      const real: Record<string, unknown> = {};
      const checked: Record<string, unknown> = {};
      for (const [name, value] of form.entries()) {
        real[name] = value;
        checked[name] = typeof value === "string" ? value : value.name;
      }
      const schema = declaredBody.content["multipart/form-data"]?.schema;
      if (schema) problems.push(...valid.body(schema, checked).faults);
      body = real;
    } else if (declaredBody) {
      const text = new TextDecoder().decode(await readBody(request, MAX_JSON_BODY_BYTES));
      if (text === "") {
        if (declaredBody.required) problems.push({ location: "body", message: "is required" });
      } else {
        const media = mediaTypeOf(request.headers.get("content-type"));
        const accepted = Object.keys(declaredBody.content);
        if (!accepted.includes(media)) {
          throw new ApiProblem("unsupported-media-type",
            `${route.operationId} reads ${accepted.join(", ")}, not ${media || "an unlabelled body"}.`);
        }
        if (isJsonMedia(media)) {
          try {
            body = JSON.parse(text);
          } catch {
            throw new ApiProblem("invalid-request", "The body is not valid JSON.",
              { errors: [{ location: "body", message: "is not valid JSON" }] });
          }
          const schema = declaredBody.content[media]?.schema;
          if (schema) problems.push(...valid.body(schema, body).faults);
        } else {
          body = text;
        }
      }
    }

    if (problems.length) {
      throw new ApiProblem("invalid-request", `${problems.length} problem${problems.length === 1 ? "" : "s"} with the request.`,
        { errors: problems });
    }
    return { path: path.value, query: query.value, headers: headers.value, body };
  }

  function render(route: Route, reply: Awaited<ReturnType<AnyHandler>>): Response {
    /* A STATUS THE SPEC DOES NOT NAME IS A BUG, not a response. The contract is
       what clients were told; a handler that answers outside it is wrong even
       when the answer is sensible. The type system stops it at compile time, and
       this is the check for a map that bypassed the types. */
    const declared = route.operation.responses[String(reply.status)] === undefined
      ? undefined : responseOf(spec, route.operation, reply.status);
    if (!declared) {
      throw new Error(`${route.operationId} replied ${reply.status}, which its spec does not declare.`);
    }
    const headers: Record<string, string> = { ...BASE_HEADERS, ...reply.headers };
    if (reply.body === undefined) return new Response(null, { status: reply.status, headers });

    const media = Object.keys(declared.content ?? {})[0] ?? "application/json";
    headers["content-type"] = media;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers });
  }

  const dispatch = async (request: Request): Promise<Response> => {
    try {
      return await run(request);
    } catch (e) {
      const instance = new URL(request.url).pathname;
      if (e instanceof ApiProblem) return problemResponse(e, instance);
      if (e instanceof PermissionDenied) {
        return problemResponse(
          new ApiProblem("forbidden", e.message, { requiredPermission: e.permission }), instance,
        );
      }
      /* Before OperationRefused: a not-found IS a refusal, and must not be answered as one. */
      if (e instanceof OperationNotFound) return problemResponse(new ApiProblem("not-found", e.message), instance);
      if (e instanceof IdempotencyKeyReused) {
        return problemResponse(new ApiProblem("idempotency-key-reused", e.message), instance);
      }
      if (e instanceof IdempotencyInFlight) {
        return problemResponse(new ApiProblem("idempotency-in-flight", e.message), instance);
      }
      if (e instanceof JobBusy) return problemResponse(new ApiProblem("already-running", e.message), instance);
      /* The request is wrong whatever the data holds, so 400 and not `refused`. */
      if (e instanceof InvalidMonthRange) return problemResponse(new ApiProblem("invalid-request", e.message), instance);
      if (e instanceof OperationRefused) return problemResponse(new ApiProblem("refused", e.message), instance);
      console.error(`api: ${request.method} ${instance} failed`, e);
      return problemResponse(new ApiProblem("internal-error"), instance);
    }
  };

  return Object.assign(dispatch, { router, validators: valid });
}
