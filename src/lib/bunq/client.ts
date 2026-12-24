import { createHash, createSign, generateKeyPairSync } from "node:crypto";

/* ---------------------------------------------------------------------------
   bunq public API v1 client.

   The three-step context flow (installation → device-server → session-server)
   is expensive and rate-limited, so the resulting keypair, installation token
   and device registration are kept and reused. Only the session token is
   short-lived and refreshed on demand.

   THE CONTEXT BELONGS TO ONE CONNECTION AND LEAVES THIS FILE ONLY AS A STRING.
   It used to be one plaintext JSON file for the whole process, which was wrong
   three ways at once: a copy of the data volume held a live session and the
   signing key in the clear, beside a credential envelope that same volume could
   not open, and disconnecting never removed it; any reader's connect attempt
   (a junk key was enough, it is tried before it is validated) overwrote the one
   slot and made every other reader re-register an installation against an API
   that rate-limits that; and a key sharing its first four characters, last four
   and length took over another reader's stored session without bunq ever seeing
   it. Now the caller hands in the state it keeps for THIS connection and a
   `save` that stores it back inside that connection's encrypted secret
   (`lib/sources/credentials.ts`). Nothing here touches the disk, and a state is
   bound to the SHA-256 of the key it was opened with, so one that does not match
   is dropped rather than reused.

   Request signing: since April 2020 bunq only requires X-Bunq-Client-Signature
   on session creation and payment creation. The signature covers the raw
   request body ONLY — not method, path or headers — as SHA256-with-RSA,
   base64. The signed bytes must be byte-identical to what is transmitted, so
   the serialised body is built once and reused for both.
--------------------------------------------------------------------------- */

const BASE = process.env.BUNQ_API_BASE ?? "https://api.bunq.com";
const UA = "khipu/1.0";

type Context = {
  privateKey: string;
  publicKey: string;
  installationToken?: string;
  deviceRegistered?: boolean;
  sessionToken?: string;
  sessionExpiresAt?: number;
  userId?: number;
  /** SHA-256 of the API key this context was opened with, so it is never reused for another. */
  apiKeyHash?: string;
};

/**
 * What the caller keeps for one connection: the context as an opaque string, and where to put it back.
 * `save` is awaited, because a state that was not stored is a registration bunq has and Khipu has forgotten.
 */
export type BunqSession = {
  state?: string;
  save?: (state: string) => Promise<void>;
};

export type BunqAccount = {
  id: number;
  description: string;
  iban: string | null;
  currency: string;
  balance: number;
  type: string;
};

export type BunqPayment = {
  id: number;
  created: string;
  amount: number;
  currency: string;
  description: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  /**
   * Where the payment was made (#150), or null when bunq does not say. `payments()`
   * argues where it comes from; it is never derived from coordinates.
   */
  country: string | null;
};

/**
 * THE COUNTRY OF A PAYMENT MADE SOMEWHERE, AS bunq STATES IT.
 *
 * bunq's `geolocation` is four numbers (latitude, longitude, altitude, radius)
 * and carries no country, whatever a reading of the field name suggests. The
 * country bunq states is the counterparty's, `counterparty_alias.country`
 * (ISO 3166-1 alpha-2). For a payment made at a terminal the counterparty is the
 * merchant, so its country is where the card was used. For a transfer it is
 * where the recipient banks: the reader was not there, and a payment to a
 * friend's Spanish IBAN is not a trip to Spain.
 *
 * So the geolocation decides WHETHER the payment happened at a place, and the
 * counterparty says WHERE. A geolocation of zeros is what a request with no
 * position sends (this client sends one itself), so it states no place.
 * Coordinates are never turned into a country: that would be Khipu naming a
 * place the bank did not.
 */
// `any`: the Payment as bunq returned it, untyped like the rest of `payments()`'s reading.
function countryOf(p: any): string | null {
  const g = p.geolocation;
  const located = g != null && (Number(g.latitude) !== 0 || Number(g.longitude) !== 0);
  if (!located) return null;
  const c = p.counterparty_alias?.country;
  // bunq writes "000" for an unknown country on a user label; anything not alpha-2 is not a country.
  return typeof c === "string" && /^[A-Za-z]{2}$/.test(c) ? c.toUpperCase() : null;
}

function freshContext(): Context {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { privateKey, publicKey };
}

/** The whole key, hashed: eight characters of it identified nothing a second reader could not reproduce. */
const keyHash = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

/** A stored state that does not parse, or was opened with another key, is no state: a fresh installation follows. */
function contextFor(apiKey: string, state: string | undefined): Context {
  if (state) {
    try {
      const c = JSON.parse(state) as Context;
      if (c && typeof c.privateKey === "string" && typeof c.publicKey === "string" && c.apiKeyHash === keyHash(apiKey)) return c;
    } catch { /* unreadable: start again */ }
  }
  return { ...freshContext(), apiKeyHash: keyHash(apiKey) };
}

export class BunqClient {
  private ctx: Context;
  constructor(private apiKey: string, private session: BunqSession = {}) {
    this.ctx = contextFor(apiKey, session.state);
  }

  private async persist() {
    await this.session.save?.(JSON.stringify(this.ctx));
  }

  private sign(body: string) {
    return createSign("sha256").update(body, "utf8").sign(this.ctx.privateKey, "base64");
  }

  private async call<T>(
    method: "GET" | "POST",
    path: string,
    opts: { body?: unknown; token?: string; sign?: boolean } = {},
  ): Promise<T> {
    // Serialise once — the signature must cover exactly the bytes we send.
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string> = {
      "Cache-Control": "no-cache",
      "User-Agent": UA,
      "X-Bunq-Language": "en_US",
      "X-Bunq-Region": "en_US",
      "X-Bunq-Geolocation": "0 0 0 0 000",
      "X-Bunq-Client-Request-Id": `${Date.now()}-${Math.round(Math.random() * 1e9)}`,
    };
    if (body) headers["Content-Type"] = "application/json";
    if (opts.token) headers["X-Bunq-Client-Authentication"] = opts.token;
    if (opts.sign && body) headers["X-Bunq-Client-Signature"] = this.sign(body);

    const res = await fetch(`${BASE}${path}`, { method, headers, body });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 400);
      try {
        const j = JSON.parse(text);
        detail = j.Error?.map((e: { error_description: string }) => e.error_description).join("; ") ?? detail;
      } catch { /* keep the raw text */ }
      /* bunq's OWN WORDS, NOT THE REQUEST LINE. This read
         "bunq GET /v1/user/5780505/monetary-account?count=200 → 400: …" — the
         path carried the reader's bunq user id into the sync feed and the
         Connections row, where it told them nothing they could act on. The
         line is kept on the error for whoever is debugging, not in its text. */
      const err = new Error(`bunq refused the request (HTTP ${res.status}): ${detail}`);
      (err as Error & { request?: string }).request = `${method} ${path}`;
      throw err;
    }
    return JSON.parse(text) as T;
  }

  /** Establish (or reuse) the API context. Idempotent and safe to call often. */
  async connect(): Promise<{ userId: number; reused: boolean }> {
    const stillValid = this.ctx.sessionToken && (this.ctx.sessionExpiresAt ?? 0) > Date.now() + 60_000;
    if (stillValid && this.ctx.userId) return { userId: this.ctx.userId, reused: true };

    if (!this.ctx.installationToken) {
      const r = await this.call<{ Response: Array<Record<string, { token?: string }>> }>(
        "POST", "/v1/installation", { body: { client_public_key: this.ctx.publicKey } },
      );
      const tok = r.Response.find((x) => "Token" in x)?.Token?.token;
      if (!tok) throw new Error("bunq installation returned no token");
      this.ctx.installationToken = tok;
      this.ctx.deviceRegistered = false;
      await this.persist();
    }

    if (!this.ctx.deviceRegistered) {
      try {
        await this.call("POST", "/v1/device-server", {
          token: this.ctx.installationToken,
          body: { description: UA, secret: this.apiKey },
        });
      } catch (e) {
        // A device for this key may already exist from a previous run; that is fine.
        if (!/already|exists/i.test(String(e))) throw e;
      }
      this.ctx.deviceRegistered = true;
      await this.persist();
    }

    const r = await this.call<{ Response: Array<Record<string, unknown>> }>(
      "POST", "/v1/session-server",
      { token: this.ctx.installationToken, body: { secret: this.apiKey }, sign: true },
    );
    const token = (r.Response.find((x) => "Token" in x) as { Token?: { token: string } })?.Token?.token;
    const userEntry = r.Response.find((x) => Object.keys(x)[0]?.startsWith("User"));
    const user = userEntry ? (Object.values(userEntry)[0] as { id: number }) : undefined;
    if (!token || !user) throw new Error("bunq session-server returned no token or user");

    this.ctx.sessionToken = token;
    this.ctx.userId = user.id;
    // Auto-logout defaults to a week; refresh well before that.
    this.ctx.sessionExpiresAt = Date.now() + 6 * 24 * 3600 * 1000;
    await this.persist();
    return { userId: user.id, reused: false };
  }

  async accounts(): Promise<BunqAccount[]> {
    const { userId } = await this.connect();
    const r = await this.call<{ Response: Array<Record<string, any>> }>(
      "GET", `/v1/user/${userId}/monetary-account?count=200`, { token: this.ctx.sessionToken },
    );
    return r.Response.flatMap((entry) => {
      const [type, a] = Object.entries(entry)[0] as [string, any];
      if (!a?.id || a.status !== "ACTIVE") return [];
      const iban = a.alias?.find((x: any) => x.type === "IBAN")?.value ?? null;
      return [{
        id: a.id,
        description: a.description ?? iban ?? String(a.id),
        iban,
        currency: a.currency ?? "EUR",
        balance: Number(a.balance?.value ?? 0),
        type,
      }];
    });
  }

  /** Payments for one account, newest first, paged until `since` is passed. */
  async payments(accountId: number, since?: string): Promise<BunqPayment[]> {
    const { userId } = await this.connect();
    const out: BunqPayment[] = [];
    let path: string | null = `/v1/user/${userId}/monetary-account/${accountId}/payment?count=200`;

    while (path) {
      const r: { Response: Array<{ Payment: any }>; Pagination?: { older_url?: string | null } } =
        await this.call("GET", path, { token: this.ctx.sessionToken });

      for (const { Payment: p } of r.Response) {
        if (!p) continue;
        const created = String(p.created).slice(0, 10);
        if (since && created < since) return out;
        out.push({
          id: p.id,
          created,
          amount: Number(p.amount?.value ?? 0),
          currency: p.amount?.currency ?? "EUR",
          description: (p.description ?? "").trim() || p.type || "payment",
          counterpartyName: p.counterparty_alias?.display_name ?? null,
          counterpartyIban: p.counterparty_alias?.iban
            ?? p.counterparty_alias?.alias?.find?.((x: any) => x.type === "IBAN")?.value
            ?? null,
          country: countryOf(p),
        });
      }
      path = r.Pagination?.older_url ?? null;
    }
    return out;
  }
}

export function requireApiKey(): string {
  const k = process.env.BUNQ_API_KEY;
  if (!k) {
    throw new Error(
      "BUNQ_API_KEY is not set.\n" +
      "  1. bunq app → Profile → Security & Settings → Developers → API keys → Add\n" +
      "  2. Choose 'API key for the bunq API', copy it\n" +
      "  3. Put it in .env.local as:  BUNQ_API_KEY=your-key-here\n" +
      "  .env.local is gitignored and the key never reaches the browser.",
    );
  }
  return k;
}
