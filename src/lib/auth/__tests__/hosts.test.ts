import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedHostnames, hostRefusal, type RequestOrigin } from "../hosts";

/* X-b0ab212816: single-user mode has no login, so which NAME the browser used is the only thing
   standing between a page on the web and the owner's data (DNS rebinding makes that page
   same-origin with a loopback Khipu). */

const ask = (req: RequestOrigin, env: Record<string, string | undefined> = {}) => hostRefusal(req, env);

test("the loopback names are always expected, with any port", () => {
  for (const host of ["localhost", "localhost:3000", "127.0.0.1:3300", "[::1]:3000", "LOCALHOST"]) {
    assert.equal(ask({ host }), null, host);
  }
});

test("THE REBINDING: a hostname the operator did not name is refused, whatever address it resolves to", () => {
  const refusal = ask({ host: "attacker.example:3000", origin: "http://attacker.example:3000" });
  assert.match(refusal ?? "", /attacker\.example/);
  assert.match(refusal ?? "", /KHIPU_ALLOWED_HOSTS/);
  assert.notEqual(ask({ host: "192.168.1.20:3000" }), null, "a LAN address is not assumed to be the owner's");
  assert.notEqual(ask({ host: undefined }), null, "no Host at all is not a Khipu request");
  assert.notEqual(ask({ host: "bad host" }), null);
});

test("APP_BASE_URL's host and KHIPU_ALLOWED_HOSTS extend the list", () => {
  const env = { APP_BASE_URL: "https://khipu.home.test/", KHIPU_ALLOWED_HOSTS: " nas.lan , 10.0.0.5:3000 ,, " };
  assert.deepEqual([...allowedHostnames(env)].sort(),
    ["10.0.0.5", "127.0.0.1", "[::1]", "khipu.home.test", "localhost", "nas.lan"].sort());
  for (const host of ["khipu.home.test", "nas.lan:3000", "10.0.0.5"]) assert.equal(ask({ host }, env), null, host);
  assert.notEqual(ask({ host: "other.lan" }, env), null);
});

test("an Origin must be expected too, and 'null' is not", () => {
  assert.equal(ask({ host: "localhost:3000", origin: "http://localhost:3000" }), null);
  assert.notEqual(ask({ host: "localhost:3000", origin: "https://evil.example" }), null);
  assert.notEqual(ask({ host: "localhost:3000", origin: "null" }), null);
  assert.notEqual(ask({ host: "localhost:3000", origin: "not a url" }), null);
});

test("a forwarded host must be expected as well as Host: a page can set that header itself after a rebind", () => {
  assert.equal(ask({ host: "localhost:3000", forwardedHost: "localhost" }), null);
  assert.notEqual(ask({ host: "localhost:3000", forwardedHost: "evil.example" }), null);
  assert.equal(ask({ host: "khipu:3000", forwardedHost: "khipu.home.test" },
    { KHIPU_ALLOWED_HOSTS: "khipu,khipu.home.test" }), null);
});

test("an unparseable APP_BASE_URL adds nothing instead of throwing", () => {
  assert.deepEqual([...allowedHostnames({ APP_BASE_URL: "not a url" })].sort(), ["127.0.0.1", "[::1]", "localhost"]);
});
