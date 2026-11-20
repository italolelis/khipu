import type { GlobalScope } from "@/lib/scope";
import { isFetchableHost } from "./normalise";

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
  return row?.data && row.contentType ? { data: row.data, contentType: row.contentType } : null;
}

const isImage = (contentType: string | null) =>
  !!contentType && /^image\/(png|x-icon|vnd\.microsoft\.icon|jpeg|gif|webp|svg\+xml)/i.test(contentType);

/**
 * Fetch and cache, or record that there was nothing to fetch.
 *
 * Returns what is cached when it already has it, so callers do not need to
 * check first. Never throws: a missing logo is cosmetic and must not be able to
 * fail a page.
 */
export async function fetchLogo(g: GlobalScope, domain: string): Promise<CachedLogo> {
  const host = domain.trim().toLowerCase();
  if (!isFetchableHost(host)) return null;

  const existing = await g.shared.logos.find(host);
  if (existing?.data && existing.contentType) {
    return { data: existing.data, contentType: existing.contentType };
  }
  if (existing?.failedAt && Date.now() - existing.failedAt * 1000 < RETRY_FAILED_AFTER_MS) {
    return null;
  }

  let failure = "no icon found";
  for (const path of CANDIDATE_PATHS) {
    try {
      const response = await fetch(`https://${host}${path}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "follow",
        // Some sites serve a placeholder to unknown agents; this is honest about
        // what we are without pretending to be a browser.
        headers: { "user-agent": "khipu (self-hosted personal finance; logo cache)" },
      });
      if (!response.ok) { failure = `HTTP ${response.status}`; continue; }

      const contentType = response.headers.get("content-type");
      if (!isImage(contentType)) { failure = `not an image (${contentType ?? "no type"})`; continue; }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) { failure = "empty response"; continue; }
      if (bytes.length > MAX_BYTES) { failure = `too large (${bytes.length} bytes)`; continue; }

      const record = {
        domain: host,
        data: Buffer.from(bytes).toString("base64"),
        contentType: contentType!.split(";")[0]!,
        fetchedAt: Math.floor(Date.now() / 1000),
        failedAt: null,
        failure: null,
      };
      await g.shared.logos.record(record);
      return { data: record.data, contentType: record.contentType };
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
