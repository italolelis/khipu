import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSpec } from "@/api/spec";
import { callApi, ConformanceError, type Via } from "./harness";

/* ---------------------------------------------------------------------------
   THE HARNESS CAN FAIL. khipu-private#239: "validates every response against the spec and
   fails on a mismatch — mutation-tested".

   A check that has only ever passed is a check nobody knows works. Each test
   below hands the harness a response that is wrong in exactly one way and
   asserts it is refused FOR THAT REASON; the first is the control that the same
   call with the right answer passes, so each refusal can only be the mutation.
--------------------------------------------------------------------------- */

const json = (body: unknown, init: ResponseInit = {}, type = "application/json") =>
  new Response(JSON.stringify(body), { status: 200, ...init, headers: { "content-type": type, ...init.headers } });

const good = { name: "Khipu API", version: "0.1.0", server_version: "1.0.0", capabilities: [], links: [{ rel: "self", href: "/api" }] };

const via = (respond: () => Response): Via => async () => respond();

const refuses = (promise: Promise<unknown>, reason: RegExp) =>
  assert.rejects(promise, (e) => {
    assert.ok(e instanceof ConformanceError, `expected a ConformanceError, got ${String(e)}`);
    assert.match(e.message, reason);
    return true;
  });

test("CONTROL: a conforming response passes", async () => {
  const r = await callApi("GET", "/api", { via: via(() => json(good)) });
  assert.deepEqual(r.body, good);
});

test("a required property missing is refused", async () => {
  const { links: _links, ...noLinks } = good;
  await refuses(callApi("GET", "/api", { via: via(() => json(noLinks)) }), /response\.links is required/);
});

test("a property of the wrong type is refused", async () => {
  await refuses(callApi("GET", "/api", { via: via(() => json({ ...good, version: 1 })) }), /response\.version/);
});

test("a nested fault is located", async () => {
  await refuses(
    callApi("GET", "/api", { via: via(() => json({ ...good, links: [{ rel: "self" }] })) }),
    /response\.links\.0\.href is required/,
  );
});

test("a status the operation does not declare is refused", async () => {
  const spec = structuredClone(loadSpec());
  delete spec.paths["/"]!.get!.responses.default;
  await refuses(callApi("GET", "/api", { spec, via: via(() => json(good, { status: 202 })) }), /does not declare status 202/);
});

test("a content type the response does not declare is refused", async () => {
  await refuses(callApi("GET", "/api", { via: via(() => json(good, {}, "text/plain")) }), /content type "text\/plain"/);
});

test("a body on a response that declares none is refused", async () => {
  const spec = structuredClone(loadSpec());
  spec.paths["/"]!.get!.responses["202"] = { description: "accepted, nothing to say" };
  await refuses(callApi("GET", "/api", { spec, via: via(() => json(good, { status: 202 })) }), /declares no content but has a body/);
});

test("an unmatched request answered with HTML is refused: only a Problem conforms", async () => {
  await refuses(
    callApi("GET", "/api/nope", { via: via(() => new Response("<h1>404</h1>", { status: 404, headers: { "content-type": "text/html" } })) }),
    /must answer application\/problem\+json/,
  );
});

test("a Problem whose `type` is outside the published namespace is refused", async () => {
  const body = { type: "https://example.com/oops", title: "x", status: 404 };
  await refuses(callApi("GET", "/api/nope", { via: via(() => json(body, { status: 404 }, "application/problem+json")) }), /outside/);
});

test("a Problem whose body status disagrees with the HTTP status is refused", async () => {
  const body = { type: "https://khipu.money/problems/not-found", title: "x", status: 400 };
  await refuses(callApi("GET", "/api/nope", { via: via(() => json(body, { status: 404 }, "application/problem+json")) }), /differs from HTTP status/);
});

test("a Problem missing a required field is refused", async () => {
  const body = { type: "https://khipu.money/problems/not-found", status: 404 };
  await refuses(callApi("GET", "/api/nope", { via: via(() => json(body, { status: 404 }, "application/problem+json")) }), /response\.title is required/);
});

test("a body that says it is JSON and is not is refused", async () => {
  await refuses(
    callApi("GET", "/api", { via: via(() => new Response("{nope", { headers: { "content-type": "application/json" } })) }),
    /not valid JSON/,
  );
});
