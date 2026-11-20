/* ---------------------------------------------------------------------------
   openFIGI — ISIN to exchange ticker.

   This exists to solve one specific, verified failure. Yahoo's own ISIN search
   for IE00B4L5Y983 (iShares Core MSCI World) returns IWDA.L — the London
   listing, quoted in USD — for a fund actually held on Xetra in euros. The
   price is not wrong, but it drags an unnecessary currency conversion through
   every valuation and every return figure derived from it.

   openFIGI maps an ISIN to its listings WITH exchange codes, so the Xetra line
   can be picked deliberately instead of hoped for. Free, no key required at
   25 requests per minute, 10 identifiers per request, and FIGI identifiers are
   permissively licensed.

   It is a HINT GENERATOR, not a price source: it returns a ticker, which still
   has to be probed against the price provider. A ticker openFIGI knows about
   is not necessarily one Yahoo charts.
--------------------------------------------------------------------------- */

const URL = "https://api.openfigi.com/v3/mapping";

/** Exchange code → Yahoo suffix, best listing first. */
const EXCHANGE_SUFFIX: Array<[string, string]> = [
  ["GR", ".DE"],   // Xetra — the euro listing, and the deepest for most UCITS ETFs
  ["GY", ".DE"],   // Xetra (alternate code)
  ["NA", ".AS"],   // Amsterdam, also euro
  ["FP", ".PA"],   // Paris
  ["IM", ".MI"],   // Milan
  ["SW", ".SW"],   // Swiss
  ["LN", ".L"],    // London — last: often USD or pence
];

type FigiRow = { ticker?: string; exchCode?: string; name?: string; securityType?: string };

/**
 * Candidate Yahoo symbols for an ISIN, best first.
 *
 * Ordering is the whole value here: a euro listing on the investor's home
 * exchange beats a London one in pence, every time.
 */
export async function figiCandidates(isins: string[], apiKey?: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!isins.length) return out;

  // The unauthenticated limit is 10 identifiers per request.
  for (let i = 0; i < isins.length; i += 10) {
    const batch = isins.slice(i, i + 10);
    let body: FigiRow[][] = [];
    try {
      const res = await fetch(URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { "X-OPENFIGI-APIKEY": apiKey } : {}),
        },
        body: JSON.stringify(batch.map((idValue) => ({ idType: "ID_ISIN", idValue }))),
      });
      if (!res.ok) continue;
      const raw = await res.json() as Array<{ data?: FigiRow[]; error?: string }>;
      body = raw.map((r) => r.data ?? []);
    } catch {
      continue;   // a mapping miss is not fatal; Yahoo search is the fallback
    }

    batch.forEach((isin, j) => {
      const rows = body[j] ?? [];
      const ranked: string[] = [];
      for (const [code, suffix] of EXCHANGE_SUFFIX) {
        for (const r of rows) {
          if (r.exchCode === code && r.ticker) {
            const sym = `${r.ticker}${suffix}`;
            if (!ranked.includes(sym)) ranked.push(sym);
          }
        }
      }
      // US listings carry no suffix on Yahoo.
      for (const r of rows) {
        if ((r.exchCode === "US" || r.exchCode === "UN" || r.exchCode === "UW") && r.ticker) {
          if (!ranked.includes(r.ticker)) ranked.push(r.ticker);
        }
      }
      if (ranked.length) out.set(isin, ranked.slice(0, 6));
    });

    if (i + 10 < isins.length) await new Promise((r) => setTimeout(r, 2600));  // 25 req/min
  }
  return out;
}
