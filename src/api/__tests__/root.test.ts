import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import pkg from "../../../package.json";
import { capabilitiesOf, loadSpec, METHODS, type OpenApiDocument } from "@/api/spec";
import { callApi } from "./harness";

/* What a client reads before it holds a token, to say "this server needs Khipu
   x.y" rather than fail on its first call. */

type Root = { server_version: string; capabilities: string[] };

test("the root names the release, and nothing about the sign-in or the readers", async () => {
  const r = await callApi("GET", "/api/");
  assert.equal(r.status, 200);
  assert.equal((r.body as Root).server_version, pkg.version);
  /* Pinned: a new key on the one unauthenticated resource is a decision. */
  assert.deepEqual(Object.keys(r.body as object).sort(), ["capabilities", "links", "name", "server_version", "version"]);
});

/* A spec as it will read once a capability's Operation lands. */
const withCapabilities = (...names: string[]): OpenApiDocument => {
  const spec = structuredClone(loadSpec());
  names.forEach((name, i) => {
    spec.paths[`/pretend-${i}`] = {
      get: { operationId: `pretend${i}`, "x-capability": name, responses: {} },
    };
  });
  return spec;
};

test("a capability is announced once an operation in the spec carries it, and never before", async () => {
  assert.deepEqual(capabilitiesOf(withCapabilities()), capabilitiesOf(loadSpec()));
  assert.deepEqual(
    capabilitiesOf(withCapabilities("zz_second", "aa_first", "zz_second")).filter((c) => /^(aa|zz)_/.test(c)),
    ["aa_first", "zz_second"],
  );
  /* What the root answers is that list and no other, so there is nothing to set. */
  assert.deepEqual(((await callApi("GET", "/api")).body as Root).capabilities, capabilitiesOf(loadSpec()));
});

/* ADR-0045's `/oauth` routes are outside `/api` and the spec's paths, so what
   declares them is a security scheme: OpenAPI's own place for an OAuth flow. */
test("a security scheme carries a capability too", () => {
  const spec = structuredClone(loadSpec());
  spec.components!.securitySchemes = { pretend: { "x-capability": "aa_scheme" } };
  assert.ok(capabilitiesOf(spec).includes("aa_scheme"));
});

/* BOTH DIRECTIONS: the route or operation landing without its marker fails here,
   and so does a marker with nothing behind it. */
test("each capability ADR-0045 names is announced exactly when its code exists", () => {
  const operations = Object.values(loadSpec().paths).flatMap((item) => METHODS.map((m) => item[m]?.operationId));
  const built = {
    app_sessions: existsSync("src/app/oauth/token/route.ts"),
    native_bank_consent: operations.includes("completeBankConsent"),
  };
  for (const [name, exists] of Object.entries(built)) {
    assert.equal(capabilitiesOf(loadSpec()).includes(name), exists, name);
  }
});
