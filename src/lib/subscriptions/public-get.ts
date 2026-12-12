import dns from "node:dns";
import { BlockList, isIP } from "node:net";
import https from "node:https";

/* ---------------------------------------------------------------------------
   An HTTPS GET that can only reach the public internet.

   WHY THE CHECK LIVES ON THE CONNECTION. `isFetchableHost` is a syntactic test
   over a NAME, and `127.0.0.1.nip.io`, or any domain the caller controls, passes
   it and then resolves to loopback, the cloud metadata address or a neighbour on
   the LAN. A resolve-then-fetch check is no better: the second lookup `fetch`
   does can answer differently (DNS rebinding). So the decision is taken on the
   address the socket is about to open, in the `lookup` the connection itself
   uses, and the connection can only go where that lookup said.

   WHY NOT `fetch`. Node's global `fetch` takes no lookup hook without the
   `undici` package as a direct dependency, and it follows redirects on its own,
   which means a hop to an internal address that nobody checked. This returns
   the redirect to the caller, which re-validates each hop.

   ADDRESS CLASSES ARE AN ALLOW-LIST FOR IPv6 (global unicast 2000::/3 and
   little else) because the reserved space there is large and grows, and a
   DENY-LIST FOR IPv4 because almost all of it is public and its reserved
   blocks are a short, closed list.
--------------------------------------------------------------------------- */

const V4_DENY = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) V4_DENY.addSubnet(net, bits, "ipv4");

const V6_ALLOW = new BlockList();
V6_ALLOW.addSubnet("2000::", 3, "ipv6");
const V6_DENY = new BlockList();
// Teredo, documentation and 6to4 (which embeds an IPv4 address nobody checked).
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) V6_DENY.addSubnet(net, bits, "ipv6");

/** An IPv4 address carried inside an IPv6 one (`::ffff:a.b.c.d`, NAT64): judged as the IPv4 it is. */
function embeddedV4(v6: string): string | null {
  // The URL parser is the normaliser: `::ffff:127.0.0.1` becomes `::ffff:7f00:1`.
  let host: string;
  try { host = new URL(`http://[${v6}]`).hostname.slice(1, -1); } catch { return null; }
  const m = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (!m) return null;
  const hi = parseInt(m[1]!, 16), lo = parseInt(m[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !V4_DENY.check(ip, "ipv4");
  if (family === 6) {
    const v4 = embeddedV4(ip);
    if (v4) return isPublicAddress(v4);
    return V6_ALLOW.check(ip, "ipv6") && !V6_DENY.check(ip, "ipv6");
  }
  return false;
}

type Resolved = { address: string; family: number };
type LookupCb = (err: Error | null, address: string | Resolved[], family?: number) => void;
type Resolver = (host: string, options: dns.LookupAllOptions, cb: (e: NodeJS.ErrnoException | null, a: Resolved[]) => void) => void;

/**
 * A `lookup` for `net.connect` that refuses any answer containing a non-public
 * address. One private record among public ones is refused too, because the
 * connection may pick any of them.
 */
export function guardedLookup(resolve: Resolver = dns.lookup as unknown as Resolver) {
  return (host: string, options: { all?: boolean; family?: number } | undefined, cb: LookupCb) => {
    resolve(host, { ...(options ?? {}), all: true } as dns.LookupAllOptions, (err, addrs) => {
      if (err) return cb(err, []);
      const bad = addrs.find((a) => !isPublicAddress(a.address));
      if (bad || addrs.length === 0) return cb(new Error(`${host} is not a public address`), []);
      if (options?.all) return cb(null, addrs);
      return cb(null, addrs[0]!.address, addrs[0]!.family);
    });
  };
}

export type PublicResponse = {
  status: number;
  contentType: string | null;
  location: string | null;
  contentLength: number | null;
  /** The body as it arrives; nothing is buffered here. */
  chunks: AsyncIterable<Uint8Array>;
  /** Tear the connection down: the reader stops before the body ends. */
  abort: () => void;
};

export type PublicGet = (url: URL, signal: AbortSignal) => Promise<PublicResponse>;

export const publicGet: PublicGet = (url, signal) =>
  new Promise((resolve, reject) => {
    // A literal skips `lookup` entirely, so it is refused here.
    if (url.protocol !== "https:" || isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) {
      return reject(new Error("not a public https host"));
    }
    const req = https.request(url, {
      method: "GET",
      lookup: guardedLookup() as never,
      agent: false,
      signal,
      headers: {
        // Some sites serve a placeholder to unknown agents; this is honest about
        // what we are without pretending to be a browser.
        "user-agent": "khipu (self-hosted personal finance; logo cache)",
        "accept-encoding": "identity",
      },
    }, (res) => {
      const length = Number(res.headers["content-length"]);
      resolve({
        status: res.statusCode ?? 0,
        contentType: res.headers["content-type"] ?? null,
        location: res.headers.location ?? null,
        contentLength: Number.isFinite(length) ? length : null,
        chunks: res,
        abort: () => res.destroy(),
      });
    });
    req.on("error", reject);
    req.end();
  });
