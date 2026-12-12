import assert from "node:assert/strict";
import { mock, test } from "node:test";

/* ---------------------------------------------------------------------------
   Every response of `/internal/logo/<domain>` is inert to a browser.

   Even a raster logo is remote bytes served from the app's own origin, so the
   route sandboxes and refuses sniffing on EVERY answer, 404s included: the
   header is what holds if the type check upstream is ever wrong.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const asExports = (e: object) => ({ [EXPORTS_KEY]: e }) as Parameters<typeof mock.module>[1];

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
let result: unknown = { status: "none" };

mock.module("@/lib/auth/current", asExports({ currentScope: async () => ({}) }));
mock.module("@/services/operation", asExports({ sessionContext: (s: unknown) => s }));
mock.module("@/services/subscriptions", asExports({
  isLogoHost: (d: string) => d.includes("."),
  getLogo: async () => result,
}));

const { GET } = await import("@/app/internal/logo/[domain]/route");
const visit = (domain: string) => GET(new Request("http://khipu.test/internal/logo/" + domain), {
  params: Promise.resolve({ domain }),
});

const inert = (res: Response) => {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("content-security-policy"), "sandbox; default-src 'none'");
};

test("A LOGO IS SERVED SANDBOXED AND UNSNIFFABLE", async () => {
  result = { status: "ok", logo: { data: PNG.toString("base64"), contentType: "image/png" } };
  const res = await visit("shop.example.net");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  inert(res);
});

test("EVERY REFUSAL CARRIES THE SAME HEADERS", async () => {
  inert(await visit("localhost"));
  result = { status: "none" };
  inert(await visit("shop.example.net"));
  result = { status: "disabled" };
  inert(await visit("shop.example.net"));
});

test("A NON-RASTER LOGO THAT REACHES THE ROUTE IS NOT SERVED", async () => {
  result = { status: "ok", logo: { data: SVG.toString("base64"), contentType: "image/svg+xml" } };
  const res = await visit("evil.example.net");
  assert.equal(res.status, 404);
  inert(res);
});
