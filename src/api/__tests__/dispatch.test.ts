import assert from "node:assert/strict";
import { test } from "node:test";
import { createDispatcher, type AnyHandler } from "@/api/dispatch";
import { loadSpec, type OpenApiDocument } from "@/api/spec";
import { OperationRefused, PermissionDenied, sessionContext } from "@/services/operation";
import { scopeFor } from "@/lib/scope";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   THE DISPATCHER, THROUGH THE HARNESS.

   Two halves. The first drives the real route with the real spec: the
   acceptance criteria of khipu-private#239 as they appear on the wire. The second builds a
   dispatcher over a PRETEND spec with operations the real one does not have yet
   (a secured read, a write with a body, a templated path), because the pattern
   every later ticket copies has to be proved before any of them needs it —
   validation, coercion, authentication order and the error mapping have no real
   operation to run through today.
--------------------------------------------------------------------------- */

/* ------------------------------ the real route ----------------------------- */

test("GET /api is the root document, with links that follow the path it was asked on", async () => {
  const r = await callApi("GET", "/api");
  assert.equal(r.status, 200);
  const body = r.body as { name: string; version: string; links: { rel: string; href: string }[] };
  assert.equal(body.version, loadSpec().info.version);
  assert.deepEqual(body.links, [
    { rel: "self", href: "/api" },
    { rel: "docs", href: "/api/docs" },
    { rel: "spec", href: "/api/openapi.yaml" },
  ]);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("a trailing slash is the same path, not a different 404", async () => {
  assert.equal((await callApi("GET", "/api/")).status, 200);
});

test("AN UNKNOWN PATH IS PROBLEM JSON WITH A STABLE TYPE", async () => {
  const r = await callApi("GET", "/api/no-such-thing");
  assert.equal(r.status, 404);
  assert.equal(r.headers.get("content-type"), "application/problem+json");
  const p = r.body as { type: string; status: number; instance: string };
  assert.equal(p.type, "https://khipu.money/problems/not-found");
  assert.equal(p.status, 404);
  assert.equal(p.instance, "/api/no-such-thing");
});

test("AN UNKNOWN METHOD IS PROBLEM JSON TOO, and names the methods that exist", async () => {
  const r = await callApi("POST", "/api", { json: {} });
  assert.equal(r.status, 405);
  assert.equal((r.body as { type: string }).type, "https://khipu.money/problems/method-not-allowed");
  assert.equal(r.headers.get("allow"), "GET");
});

test("a path outside the server's base is not found, not routed", async () => {
  const via = createDispatcher({ spec: loadSpec(), handlers: {} });
  const res = await via(new Request("http://khipu.test/apiary"));
  assert.equal(res.status, 404);
});

test("every problem type the dispatcher can emit is documented in the spec", async () => {
  const { PROBLEMS, PROBLEM_BASE } = await import("@/api/problem");
  const problemType = loadSpec().components?.schemas?.ProblemType as { description: string } | undefined;
  const description = problemType?.description ?? "";
  assert.notEqual(description, "", "ProblemType has no description table");
  for (const slug of Object.keys(PROBLEMS)) {
    assert.ok(description.includes(`\`${slug}\``), `${PROBLEM_BASE}${slug} is not in ProblemType's table`);
  }
});

/* ------------------------------ a pretend spec ----------------------------- */

const problemRef = { $ref: "#/components/responses/Problem" };
const real = loadSpec();

const pretend: OpenApiDocument = {
  ...real,
  paths: {
    ...real.paths,
    "/widgets": {
      get: {
        operationId: "listWidgets",
        // no `security`: not marked public, so it must authenticate
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
          { name: "tag", in: "query", schema: { type: "array", items: { type: "string" } } },
        ],
        responses: {
          "200": { content: { "application/json": { schema: { type: "object", required: ["limit", "tags"], properties: { limit: { type: "integer" }, tags: { type: "array", items: { type: "string" } } } } } } },
          default: problemRef,
        },
      },
      post: {
        operationId: "createWidget",
        security: [{ bearer: [] }],
        parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["name"], additionalProperties: false, properties: { name: { type: "string", minLength: 1 } } } } },
        },
        responses: {
          "201": { content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } } },
          default: problemRef,
        },
      },
    },
    "/widgets/export": {
      get: {
        operationId: "exportWidgets", security: [],
        responses: { "200": { content: { "application/json": { schema: { type: "object" } } } }, default: problemRef },
      },
    },
    "/widgets/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
      get: {
        operationId: "getWidget", security: [],
        responses: { "200": { content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } } } }, default: problemRef },
      },
    },
    "/boom": {
      get: {
        operationId: "boom", security: [],
        responses: { "200": { content: { "application/json": { schema: { type: "object" } } } }, default: problemRef },
      },
    },
  },
};

let refusal: Error | undefined;
const handlers: Record<string, AnyHandler> = {
  getApiRoot: async () => ({ status: 200, body: { name: "x", version: "1.0.0", server_version: "1.0.0", capabilities: [], links: [] } }),
  listWidgets: async ({ query, ctx }) => {
    assert.ok(ctx, "an authenticated operation gets a context");
    return { status: 200, body: { limit: query.limit, tags: query.tag ?? [] } };
  },
  createWidget: async ({ body, headers }) => {
    if (refusal) throw refusal;
    return { status: 201, body: { name: body.name }, headers: { "x-idem": String(headers["Idempotency-Key"]) } };
  },
  exportWidgets: async () => ({ status: 200, body: { which: "export" } }),
  getWidget: async ({ path }) => ({ status: 200, body: { id: path.id } }),
  boom: async () => { throw new Error("select * from secret_table failed at /srv/app"); },
};

const scope = scopeFor("10b510b5-0000-4000-8000-0000000a1001");
const authed = createDispatcher({
  spec: pretend, handlers, authenticate: async () => sessionContext(scope),
});
const anonymous = createDispatcher({ spec: pretend, handlers });
const call = (via: typeof authed, method: string, path: string, o: Parameters<typeof callApi>[2] = {}) =>
  callApi(method, path, { ...o, via, spec: pretend });

test("AUTHENTICATION RUNS BEFORE VALIDATION, so a stranger learns nothing about the contract", async () => {
  // limit=banana is invalid, but the caller has no credential and must hear 401, not 400.
  const r = await call(anonymous, "GET", "/api/widgets?limit=banana");
  assert.equal(r.status, 401);
  assert.equal((r.body as { type: string }).type, "https://khipu.money/problems/unauthenticated");
});

test("an operation is public only when the spec says `security: []`", async () => {
  assert.equal((await call(anonymous, "GET", "/api/widgets/export")).status, 200);
  // listWidgets has NO security key at all: it fails closed.
  assert.equal((await call(anonymous, "GET", "/api/widgets")).status, 401);
});

test("query parameters are coerced, defaulted and repeated into arrays", async () => {
  const r = await call(authed, "GET", "/api/widgets?tag=a&tag=b&limit=5");
  assert.deepEqual(r.body, { limit: 5, tags: ["a", "b"] });
  assert.deepEqual((await call(authed, "GET", "/api/widgets")).body, { limit: 20, tags: [] });
});

test("a bad query is 400 with one error per fault, located", async () => {
  const r = await call(authed, "GET", "/api/widgets?limit=0&limt=5");
  assert.equal(r.status, 400);
  const errors = (r.body as { errors: { location: string; message: string }[] }).errors;
  assert.deepEqual(errors.map((e) => e.location).sort(), ["query.limit", "query.limt"]);
  assert.equal((r.body as { type: string }).type, "https://khipu.money/problems/invalid-request");
});

test("a repeated scalar parameter is refused, not silently reduced to one value", async () => {
  const r = await call(authed, "GET", "/api/widgets?limit=1&limit=2");
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.body), /more than once/);
});

test("a static path beats a templated one, whatever order the spec wrote them in", async () => {
  assert.deepEqual((await call(authed, "GET", "/api/widgets/export")).body, { which: "export" });
  assert.deepEqual((await call(authed, "GET", "/api/widgets/7")).body, { id: 7 });
  assert.equal((await call(authed, "GET", "/api/widgets/seven")).status, 400);
});

test("a valid body reaches the handler with its header, and the reply keeps the handler's header", async () => {
  const r = await call(authed, "POST", "/api/widgets", { json: { name: "w" }, headers: { "idempotency-key": "k-1" } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { name: "w" });
  assert.equal(r.headers.get("x-idem"), "k-1");
});

test("a body that breaks the schema is 400 and names the field", async () => {
  const r = await call(authed, "POST", "/api/widgets", { json: { name: "", extra: 1 } });
  assert.equal(r.status, 400);
  const locs = (r.body as { errors: { location: string }[] }).errors.map((e) => e.location).sort();
  assert.deepEqual(locs, ["body.extra", "body.name"]);
});

test("a missing required body is 400, a wrong media type is 415, broken JSON is 400", async () => {
  assert.equal((await call(authed, "POST", "/api/widgets")).status, 400);
  assert.equal((await call(authed, "POST", "/api/widgets", { raw: { body: "name=w", contentType: "text/plain" } })).status, 415);
  const broken = await call(authed, "POST", "/api/widgets", { raw: { body: "{", contentType: "application/json" } });
  assert.equal(broken.status, 400);
  assert.equal((broken.body as { type: string }).type, "https://khipu.money/problems/invalid-request");
});

test("ERRORS BECOME PROBLEMS: refused is 422, denied is 403, anything else is 500 WITHOUT its cause", async () => {
  refusal = new OperationRefused("You already have an account called Main.");
  const refused = await call(authed, "POST", "/api/widgets", { json: { name: "w" } });
  assert.equal(refused.status, 422);
  assert.equal((refused.body as { detail: string }).detail, "You already have an account called Main.");

  refusal = new PermissionDenied("createWidget needs khipu.widgets.write.");
  assert.equal((await call(authed, "POST", "/api/widgets", { json: { name: "w" } })).status, 403);
  refusal = undefined;

  const logged = console.error;
  console.error = () => {};
  try {
    const r = await call(authed, "GET", "/api/boom");
    assert.equal(r.status, 500);
    assert.equal((r.body as { type: string }).type, "https://khipu.money/problems/internal-error");
    assert.doesNotMatch(JSON.stringify(r.body), /secret_table|\/srv\/app/);
  } finally {
    console.error = logged;
  }
});

test("a handler answering a status its operation does not declare is a 500, not a response", async () => {
  const wrong = createDispatcher({
    spec: pretend,
    handlers: { ...handlers, exportWidgets: async () => ({ status: 202, body: {} }) },
  });
  const logged = console.error;
  console.error = () => {};
  try {
    assert.equal((await call(wrong, "GET", "/api/widgets/export")).status, 500);
  } finally {
    console.error = logged;
  }
});

test("a spec operation with no handler registered is a 500 naming nothing to the caller", async () => {
  const { listWidgets: _drop, ...rest } = handlers;
  const missing = createDispatcher({ spec: pretend, handlers: rest, authenticate: async () => sessionContext(scope) });
  const logged = console.error;
  console.error = () => {};
  try {
    const r = await call(missing, "GET", "/api/widgets");
    assert.equal(r.status, 500);
    assert.doesNotMatch(JSON.stringify(r.body), /listWidgets/);
  } finally {
    console.error = logged;
  }
});

test("two operations with one operationId are refused when the router is built", () => {
  const dup: OpenApiDocument = {
    ...real,
    paths: { "/a": { get: { operationId: "same", security: [], responses: {} } }, "/b": { get: { operationId: "same", security: [], responses: {} } } },
  };
  assert.throws(() => createDispatcher({ spec: dup, handlers: {} }), /used twice/);
});
