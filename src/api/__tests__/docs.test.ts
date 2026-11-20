import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import * as docs from "@/app/api/docs/route";
import * as redoc from "@/app/api/docs/redoc.js/route";
import * as spec from "@/app/api/openapi.yaml/route";

/* The reference and the raw spec, as the routes serve them. */

test("/api/openapi.yaml is the file, byte for byte, as YAML", async () => {
  const res = spec.GET();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/yaml/);
  assert.equal(await res.text(), readFileSync("api/openapi.yaml", "utf8"));
});

test("/api/docs is HTML that loads the spec and its renderer from the same origin, with no inline script", async () => {
  const res = docs.GET();
  const html = await res.text();
  assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(html, /<redoc spec-url="openapi\.yaml"/);
  assert.match(html, /<script src="docs\/redoc\.js"><\/script>/);
  /* The theme is JSON inside an HTML attribute. An unescaped quote ended it early and
     the page rendered blank with a JSON syntax error, which no header assertion sees. */
  const theme = /theme="([^"]*)"/.exec(html)?.[1];
  assert.ok(theme, "the theme attribute is missing or was cut short by a quote");
  assert.doesNotThrow(() => JSON.parse(theme.replaceAll("&quot;", '"')));
  assert.doesNotMatch(html, /https?:\/\//, "the page must not name another origin");
  assert.doesNotMatch(html, /<script>[^<]/, "no inline script: the CSP says script-src 'self'");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /https?:|\*/, "the CSP allows no other origin");
});

test("/api/docs/redoc.js serves the vendored bundle, which is complete and names its licence", async () => {
  const res = redoc.GET();
  assert.match(res.headers.get("content-type") ?? "", /javascript/);
  const js = await res.text();
  assert.ok(js.length > 500_000, "the Redoc bundle is about a megabyte");
  /* api/vendor/redoc/PATCHES: stock Redoc fetches its attribution logo from a CDN, which the
     CSP blocks and which tells a third party who is reading this API. An upgrade that drops the patch fails here. */
  assert.doesNotMatch(js, /cdn\.redoc\.ly/);
  assert.ok(readFileSync("api/vendor/redoc/LICENSE", "utf8").includes("MIT License"));
  assert.equal(readFileSync("api/vendor/redoc/VERSION", "utf8").trim(), "2.5.4");
});
