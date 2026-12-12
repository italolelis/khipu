import assert from "node:assert/strict";
import { test } from "node:test";
import { guardedLookup, isPublicAddress } from "../public-get";

/* ---------------------------------------------------------------------------
   The decision is made on the RESOLVED address, at connect time.

   `isFetchableHost` is a syntactic check, and `127.0.0.1.nip.io` passes it. The
   only place that cannot be talked round is the address the socket is about to
   open, so the lookup the connection uses is the guard.
--------------------------------------------------------------------------- */

test("NON-PUBLIC ADDRESSES ARE REFUSED", () => {
  for (const ip of [
    "127.0.0.1", "127.8.8.8", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::7f00:1",
    "not-an-ip",
  ]) assert.equal(isPublicAddress(ip), false, ip);
});

test("PUBLIC ADDRESSES ARE ALLOWED, AND THE RANGE EDGES ARE EXACT", () => {
  for (const ip of ["93.184.216.34", "8.8.8.8", "172.15.255.255", "172.32.0.1", "192.169.0.1",
    "2606:2800:220:1:248:1893:25c8:1946", "::ffff:8.8.8.8"]) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test("THE CONNECTION LOOKUP REFUSES A NAME THAT RESOLVES TO A PRIVATE ADDRESS", async () => {
  const resolver = (addrs: string[]) =>
    ((_h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) =>
      cb(null, addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })))) as never;

  const run = (addrs: string[]) => new Promise<Error | null>((resolve) =>
    guardedLookup(resolver(addrs))("127.0.0.1.nip.io", { all: true }, (err) => resolve(err)));

  assert.match(String(await run(["127.0.0.1"])), /not a public address/);
  // One private answer among public ones is still refused: the connection could pick it.
  assert.match(String(await run(["93.184.216.34", "10.0.0.5"])), /not a public address/);
  assert.equal(await run(["93.184.216.34"]), null);
});
