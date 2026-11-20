/* ---------------------------------------------------------------------------
   THE IN-PROCESS API HARNESS. EVERY API TEST GOES THROUGH `callApi`.

   A test hands a standard `Request` to the catch-all's exported handler — the
   same function Next calls, against the throwaway store `test:unit` builds — and
   gets the `Response` back AFTER it has been validated against
   `api/openapi.yaml`. There is no way to read a response in a test without it
   having been checked, which is the point: a handler that answers outside the
   contract fails the suite here, rather than in an agent's parser.

   WHAT "CONFORMS" MEANS, each a way a response lies:
     - the status is one the operation declares (or its `default`);
     - the content type is one that response declares, and a response that
       declares no content has no body;
     - a JSON body validates against the schema of that media type;
     - a failure that matched no operation (an unknown path, a wrong method) is a
       Problem, validated against `components.schemas.Problem`, with a `type` in
       the published namespace and a `status` equal to the HTTP status.
   Headers are not validated: the spec does not describe them yet (khipu-private#240 onward).

   REUSE. A later ticket adds its operation to the spec and its handler, then
   writes `const r = await callApi("GET", "/accounts")` and asserts on `r.body`.
   `via` swaps in another dispatcher, which is how this file's own test proves
   the check can fail, and how khipu-private#240 will inject real authentication.

   THE VALIDATOR IS BUILT FROM THE DISPATCHER'S OWN SPEC AND ROUTER but never
   calls its code paths for responses: the dispatcher validates requests, this
   validates responses, and neither can excuse the other.
--------------------------------------------------------------------------- */
import * as route from "@/app/api/[[...path]]/route";
import { PROBLEM_BASE } from "@/api/problem";
import { buildRouter } from "@/api/router";
import { loadSpec, type OpenApiDocument } from "@/api/spec";
import { mediaTypeOf, responseOf, validators } from "@/api/validate";

export class ConformanceError extends Error {
  constructor(readonly method: string, readonly path: string, readonly reasons: string[]) {
    super(`${method} ${path} does not conform to the spec:\n  - ${reasons.join("\n  - ")}`);
  }
}

export type ApiResult = {
  status: number;
  headers: Headers;
  /** Parsed JSON for a JSON response, the text otherwise, `undefined` for no body. */
  body: unknown;
};

export type Via = (request: Request) => Promise<Response>;

const METHOD_HANDLERS: Record<string, Via | undefined> = {
  GET: route.GET, POST: route.POST, PUT: route.PUT, PATCH: route.PATCH, DELETE: route.DELETE,
};

/** The route's exported handler for a method, exactly as Next would pick it. */
export function catchAll(method: string): Via {
  const handler = METHOD_HANDLERS[method.toUpperCase()];
  if (!handler) {
    /* Next answers a method the route does not export with a bare 405 that never
       reaches the spec. The harness refuses rather than invent a response. */
    throw new Error(`The catch-all exports no ${method} handler.`);
  }
  return handler;
}

const checkers = new WeakMap<OpenApiDocument, ReturnType<typeof buildChecker>>();

/** One checker per document: building a router and compiling schemas per call would dominate a suite. */
export function conformance(doc: OpenApiDocument = loadSpec()) {
  let checker = checkers.get(doc);
  if (!checker) checkers.set(doc, (checker = buildChecker(doc)));
  return checker;
}

function buildChecker(doc: OpenApiDocument) {
  const router = buildRouter(doc);
  const valid = validators(doc);

  return async function check(request: Request, response: Response): Promise<ApiResult> {
    const url = new URL(request.url);
    const reasons: string[] = [];
    const fail = (why: string) => reasons.push(why);

    const media = mediaTypeOf(response.headers.get("content-type"));
    const text = await response.clone().text();
    let body: unknown = text === "" ? undefined : text;
    if (text !== "" && (media === "application/json" || media.endsWith("+json"))) {
      try { body = JSON.parse(text); } catch { fail(`the ${media} body is not valid JSON`); }
    }

    const found = router.match(request.method, url.pathname);
    if (found.kind === "found") {
      const declared = responseOf(doc, found.route.operation, response.status);
      if (!declared) {
        fail(`${found.route.operationId} does not declare status ${response.status}`);
      } else if (!declared.content) {
        if (text !== "") fail(`${response.status} declares no content but has a body`);
      } else if (!(media in declared.content)) {
        fail(`content type "${media}" is not one of ${Object.keys(declared.content).join(", ")}`);
      } else {
        const result = valid.response(declared.content, media, body);
        for (const f of result.faults) fail(`${f.location} ${f.message}`);
      }
    } else {
      /* Nothing matched: the only conforming answer is a Problem. */
      if (media !== "application/problem+json") {
        fail(`an unmatched request must answer application/problem+json, got "${media}"`);
      } else {
        const problem = doc.components?.schemas?.Problem;
        if (!problem) fail("the spec defines no components.schemas.Problem");
        else for (const f of valid.response({ [media]: { schema: problem } }, media, body).faults) fail(`${f.location} ${f.message}`);
      }
    }

    if (media === "application/problem+json" && body && typeof body === "object") {
      const p = body as { type?: unknown; status?: unknown };
      if (typeof p.type !== "string" || !p.type.startsWith(PROBLEM_BASE)) {
        fail(`problem type ${String(p.type)} is outside ${PROBLEM_BASE}`);
      }
      if (p.status !== response.status) fail(`problem status ${String(p.status)} differs from HTTP status ${response.status}`);
    }

    if (reasons.length) throw new ConformanceError(request.method, url.pathname, reasons);
    return { status: response.status, headers: response.headers, body };
  };
}

export type CallOptions = {
  headers?: Record<string, string>;
  /** Sent as JSON with `content-type: application/json`; pass `raw` for anything else. */
  json?: unknown;
  raw?: { body: string; contentType: string };
  /** Sent as `multipart/form-data`; the boundary header is set by `Request`. */
  form?: FormData;
  /** Another dispatcher (and the spec it was built from), for tests of the harness itself. */
  via?: Via;
  spec?: OpenApiDocument;
};

/**
 * Call the API in-process and return the validated response.
 * `path` is what follows the host: `"/api"`, `"/api/accounts?limit=5"`.
 */
export async function callApi(method: string, path: string, options: CallOptions = {}): Promise<ApiResult> {
  const headers = new Headers(options.headers);
  let body: string | FormData | undefined;
  if (options.form) {
    body = options.form;
  } else if (options.json !== undefined) {
    body = JSON.stringify(options.json);
    headers.set("content-type", "application/json");
  } else if (options.raw) {
    body = options.raw.body;
    headers.set("content-type", options.raw.contentType);
  }
  const request = new Request(`http://khipu.test${path}`, { method, headers, body });
  const handler = options.via ?? catchAll(method);
  const response = await handler(request);
  return conformance(options.spec)(request, response);
}
