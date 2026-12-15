import assert from "node:assert/strict";
import { test } from "node:test";
import type { GlobalScope } from "@/lib/scope";
import type { StoredLogo } from "@/domain/logos";
import { cachedLogo, fetchLogo, type LogoTransport } from "../logo";

/* ---------------------------------------------------------------------------
   The logo fetcher refuses everything that is not a small raster image.

   `/internal/logo/<domain>` serves what a remote host answers from Khipu's own
   origin, so a "logo" that is an SVG (script-capable) is script in the reader's
   session. The type is decided by the BYTES, never by the remote header, and a
   row already cached under a non-raster type must not be served either.
--------------------------------------------------------------------------- */

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function fakeScope(seed: StoredLogo[] = []) {
  const rows = new Map(seed.map((r) => [r.domain, r]));
  const scope = {
    shared: { logos: {
      find: async (d: string) => rows.get(d) ?? null,
      record: async (r: StoredLogo) => { rows.set(r.domain, r); },
    } },
  } as unknown as GlobalScope;
  return { scope, rows };
}

const reply = (body: Uint8Array, over: Partial<Awaited<ReturnType<LogoTransport>>> = {}): LogoTransport =>
  async () => ({
    status: 200, contentType: "image/png", location: null, contentLength: null,
    chunks: (async function* () { yield body; })(),
    abort: () => {},
    ...over,
  });

test("AN SVG IS REFUSED AND NEVER CACHED, WHATEVER TYPE THE HOST CLAIMS", async () => {
  for (const contentType of ["image/svg+xml", "image/png", "text/html"]) {
    const { scope, rows } = fakeScope();
    assert.equal(await fetchLogo(scope, "evil.example.net", reply(SVG, { contentType })), null);
    assert.equal(rows.get("evil.example.net")?.data, null, `stored a body for ${contentType}`);
  }
});

test("A PNG IS STORED UNDER THE TYPE ITS BYTES SAY, NOT THE HEADER", async () => {
  const { scope, rows } = fakeScope();
  const logo = await fetchLogo(scope, "shop.example.net", reply(PNG, { contentType: "image/svg+xml" }));
  assert.equal(logo?.contentType, "image/png");
  assert.equal(rows.get("shop.example.net")?.contentType, "image/png");
});

test("A ROW ALREADY CACHED WITH A NON-RASTER TYPE IS NOT SERVED", async () => {
  const bad: StoredLogo = {
    domain: "evil.example.net", data: Buffer.from(SVG).toString("base64"),
    contentType: "image/svg+xml", fetchedAt: 1, failedAt: null, failure: null,
  };
  const { scope } = fakeScope([bad]);
  assert.equal(await cachedLogo(scope, "evil.example.net"), null);
  const never: LogoTransport = async () => { throw new Error("no network for a cached poisoned row"); };
  // Not served; it may be re-fetched (and refused again), but never returned.
  assert.equal(await fetchLogo(scope, "evil.example.net", never), null);
});

test("THE BODY READ STOPS AT THE LIMIT WHILE STREAMING", async () => {
  const { scope } = fakeScope();
  let pulled = 0;
  let worst = 0;
  let aborted = false;
  const chunk = new Uint8Array(50_000);
  chunk.set(PNG);
  const endless: LogoTransport = async () => ({
    status: 200, contentType: "image/png", location: null, contentLength: null,
    chunks: (async function* () {
      pulled = 0;
      for (;;) { pulled++; worst = Math.max(worst, pulled); yield chunk; if (pulled > 1000) return; }
    })(),
    abort: () => { aborted = true; },
  });
  assert.equal(await fetchLogo(scope, "big.example.net", endless), null);
  assert.ok(worst <= 6, `read ${worst} chunks of an endless body`);
  assert.ok(aborted, "the connection was not torn down");
});

test("A DECLARED CONTENT-LENGTH OVER THE LIMIT IS REFUSED WITHOUT READING", async () => {
  const { scope } = fakeScope();
  let pulled = 0;
  const t: LogoTransport = async () => ({
    status: 200, contentType: "image/png", location: null, contentLength: 5_000_000,
    chunks: (async function* () { pulled++; yield PNG; })(), abort: () => {},
  });
  assert.equal(await fetchLogo(scope, "big.example.net", t), null);
  assert.equal(pulled, 0);
});

test("A REDIRECT TO A HOST THAT IS NOT PUBLIC IS NOT FOLLOWED", async () => {
  const { scope } = fakeScope();
  const urls: string[] = [];
  const t: LogoTransport = async (url) => {
    urls.push(url.href);
    return {
      status: 302, contentType: null, location: "https://localhost/secret", contentLength: null,
      chunks: (async function* () {})(), abort: () => {},
    };
  };
  assert.equal(await fetchLogo(scope, "shop.example.net", t), null);
  assert.ok(urls.every((u) => u.startsWith("https://shop.example.net/")), urls.join());
});

test("A REDIRECT TO ANOTHER PUBLIC HOST IS FOLLOWED, OVER HTTPS ONLY", async () => {
  const { scope } = fakeScope();
  const t: LogoTransport = async (url) =>
    url.hostname === "shop.example.net"
      ? { status: 301, contentType: null, location: "https://www.shop.example.net/icon", contentLength: null,
          chunks: (async function* () {})(), abort: () => {} }
      : reply(PNG)(url, new AbortController().signal);
  assert.equal((await fetchLogo(scope, "shop.example.net", t))?.contentType, "image/png");

  const downgrade: LogoTransport = async () => ({
    status: 301, contentType: null, location: "http://shop.example.net/icon", contentLength: null,
    chunks: (async function* () {})(), abort: () => {},
  });
  assert.equal(await fetchLogo(fakeScope().scope, "shop.example.net", downgrade), null);
});
