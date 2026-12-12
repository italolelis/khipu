import type { GlobalScope } from "@/lib/scope";
import { isFetchableHost } from "./normalise";
import { publicGet, type PublicGet } from "./public-get";

export { isFetchableHost };

/* ---------------------------------------------------------------------------
   A logo, from the company's own website and nowhere else.

   THE OBVIOUS IMPLEMENTATION IS A PRIVACY LEAK. Third-party logo APIs exist,
   are free, return better artwork, and work from one request per merchant. Using
   one means sending the name or domain of every service the reader subscribes to
   to a company they have no relationship with — which, read as a list, is a
   fair summary of somebody's private life: what they watch, what they insure,
   what they treat, who they support. For a self-hosted finance app whose whole
   proposition is that the data stays on the machine, that is not a reasonable
   trade for prettier icons.

   So this asks example.com for example.com's icon. The only party who learns
   anything is a company the reader already pays every month, and what they learn
   is that a server looked them up. The bytes are then cached locally, so it is
   asked once rather than on every render.

   THE FALLBACK IS A DESIGN DECISION, NOT A FAILURE STATE. Most merchants have no
   domain on the bank statement, so most rows will never have a logo, and a list
   where a third of the rows have artwork and the rest have holes looks broken.
   The letter mark (see components/subscriptions/Logo.tsx) is therefore the
   default appearance and the image is the exception — same size, same corner
   radius, same ring, so a row does not change shape when one arrives.

   A NEGATIVE RESULT IS A RESULT. `failedAt` is recorded so a host with no icon
   is not re-fetched every time the page renders. Without it, twenty merchants
   without favicons means twenty outbound requests per page view, for ever.
--------------------------------------------------------------------------- */

/**
 * Where to look, in order of how good the result usually is.
 *
 * `apple-touch-icon.png` first because it is specified to be a large square
 * PNG, which is exactly what a 28px rounded tile wants. `favicon.ico` is the
 * universal fallback and is frequently 16px, which is why it is not first.
 *
 * Parsing the HTML for `<link rel="icon">` would find more, and was rejected:
 * it means downloading and parsing a marketing home page — hundreds of
 * kilobytes, sometimes rendered by JavaScript — to maybe find a 2KB image.
 */
const CANDIDATE_PATHS = [
  "/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png",
  "/favicon.ico",
];

/** Beyond this, it is not an icon and we are downloading somebody's hero image. */
const MAX_BYTES = 200_000;

/** A slow host must not hold a request open. */
const TIMEOUT_MS = 4_000;

/** Re-ask a host that had no icon only this often. */
const RETRY_FAILED_AFTER_MS = 30 * 86_400_000;

export type CachedLogo = { data: string; contentType: string } | null;

/** The seam tests drive: one GET that has already been told it may only reach public addresses. */
export type LogoTransport = PublicGet;

/** Redirects a logo is worth following (http to https, bare to www), each re-validated. */
const MAX_REDIRECTS = 3;

/**
 * What the BYTES are, or null. The remote `content-type` is a claim by whoever
 * runs the host and is never believed: an SVG served as `image/png` is still an
 * SVG. Only raster formats are logos; SVG, HTML and anything else that a browser
 * would execute when navigated to is not, so it has no entry here.
 */
export function sniffRaster(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 4 && at(0, 0x00, 0x00, 0x01, 0x00)) return "image/x-icon";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/** Served only if its bytes are a raster image: a row cached before this rule may hold anything. */
function servable(data: string | null, contentType: string | null): CachedLogo {
  if (!data || !contentType) return null;
  const type = sniffRaster(Buffer.from(data, "base64"));
  return type ? { data, contentType: type } : null;
}

/**
 * What is already stored. No network, so it is safe to call during a render.
 *
 * ASYNC SINCE khipu-private#149, and that is the port rather than this function: every
 * repository method returns a promise on both adapters, because `better-sqlite3`
 * is synchronous and no Postgres driver for Node is, and ADR-0004 refuses a
 * half-async data layer on the grounds that "every caller has to know which half
 * it is in". Nothing about the read changed.
 */
export async function cachedLogo(g: GlobalScope, domain: string): Promise<CachedLogo> {
  const row = await g.shared.logos.find(domain);
  return servable(row?.data ?? null, row?.contentType ?? null);
}

/** Read at most MAX_BYTES, stopping the download itself rather than judging it afterwards. */
async function readBounded(response: Awaited<ReturnType<LogoTransport>>): Promise<Uint8Array | "too large"> {
  if (response.contentLength !== null && response.contentLength > MAX_BYTES) {
    response.abort();
    return "too large";
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.chunks) {
    total += chunk.length;
    if (total > MAX_BYTES) { response.abort(); return "too large"; }
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

/** One candidate URL, following a few redirects that are each checked as a fresh host. */
async function download(start: URL, get: LogoTransport, signal: AbortSignal): Promise<Uint8Array | string> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await get(url, signal);
    if (response.status >= 300 && response.status < 400 && response.location) {
      response.abort();
      let next: URL;
      try { next = new URL(response.location, url); } catch { return "bad redirect"; }
      // Scheme, port and host can all change on a redirect: https only, the default
      // port, and a host that passes the same test as the one the reader typed.
      if (next.protocol !== "https:" || next.port !== "" || !isFetchableHost(next.hostname)) {
        return "redirect to a host that is not public";
      }
      url = next;
      continue;
    }
    if (response.status < 200 || response.status >= 300) { response.abort(); return `HTTP ${response.status}`; }
    const body = await readBounded(response);
    return body === "too large" ? "too large" : body;
  }
  return "too many redirects";
}

/**
 * Fetch and cache, or record that there was nothing to fetch.
 *
 * Returns what is cached when it already has it, so callers do not need to
 * check first. Never throws: a missing logo is cosmetic and must not be able to
 * fail a page.
 */
export async function fetchLogo(g: GlobalScope, domain: string, get: LogoTransport = publicGet): Promise<CachedLogo> {
  const host = domain.trim().toLowerCase();
  if (!isFetchableHost(host)) return null;

  const existing = await g.shared.logos.find(host);
  const cached = servable(existing?.data ?? null, existing?.contentType ?? null);
  if (cached) return cached;
  if (existing?.failedAt && Date.now() - existing.failedAt * 1000 < RETRY_FAILED_AFTER_MS) {
    return null;
  }

  let failure = "no icon found";
  for (const path of CANDIDATE_PATHS) {
    try {
      const body = await download(new URL(`https://${host}${path}`), get, AbortSignal.timeout(TIMEOUT_MS));
      if (typeof body === "string") { failure = body; continue; }
      if (!body.length) { failure = "empty response"; continue; }
      if (body.length > MAX_BYTES) { failure = `too large (${body.length} bytes)`; continue; }
      const contentType = sniffRaster(body);
      if (!contentType) { failure = "not a raster image"; continue; }

      const record = {
        domain: host,
        data: Buffer.from(body).toString("base64"),
        contentType,
        fetchedAt: Math.floor(Date.now() / 1000),
        failedAt: null,
        failure: null,
      };
      await g.shared.logos.record(record);
      return { data: record.data, contentType };
    } catch (error) {
      failure = error instanceof Error ? error.message : "fetch failed";
    }
  }

  const miss = {
    domain: host, data: null, contentType: null, fetchedAt: null,
    failedAt: Math.floor(Date.now() / 1000), failure,
  };
  await g.shared.logos.record(miss);
  return null;
}
