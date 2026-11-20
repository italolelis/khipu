# Crypto integration — primary-source research

What this is: a fact-finding pass for whether and how khipu could read crypto
holdings, price them, and identify them, done against the sources that own each
claim. It answers a fixed set of questions (below) and stops there — it does not
design the feature, choose an architecture, or decide whether crypto belongs in
the portfolio.

Researched 2026-08-02. Every claim carries the URL it came from and the date it
was fetched. Where a page stamps its own last-updated date, that is recorded too.

**Bottom line for bunq:** the bunq public API v1 does not expose crypto at all.
`GET /v1/user/{userId}/monetary-account` returns nine documented account wrapper
types and none of them is crypto; the entire OpenAPI spec contains zero
cryptocurrency references. bunq's crypto product is a white-label Kraken
integration that lives only inside the bunq app. The only machine-adjacent path
to that data is an in-app statement export the user downloads by hand.

## Confidence convention

- **VERIFIED** — a primary source (the API's own reference, changelog, terms, or
  the machine-readable spec) states it directly.
- **UNCLEAR** — the primary source is silent or ambiguous; the absence is itself
  the finding, and is recorded as such rather than filled in by guessing.
- **SECONDARY** — only non-primary sources (news, marketing, support summaries,
  blog posts) were found. Called out every time.

---

## Priority 1 — bunq (the blocker)

### 1. Does the API expose crypto? What are the monetary-account wrapper types?

**VERIFIED — no crypto is exposed.**

The definitive source is bunq's own OpenAPI 3.0.0 specification, `swagger.json`,
in the official documentation repository
(https://raw.githubusercontent.com/bunq/doc/develop/swagger.json, fetched
2026-08-02; OpenAPI `info.title` = "bunq API"). The response schema for
`GET /user/{userID}/monetary-account` is an array of `MonetaryAccountListing`
objects. That listing object is a polymorphic wrapper: exactly one key is
present per entry, and the app already relies on this — `BunqClient.accounts()`
takes `Object.entries(entry)[0]` as `[type, account]` (`src/lib/bunq/client.ts:172-173`).

The `MonetaryAccountListing` schema declares **nine** possible wrapper keys, and
this is the complete, actionable list the app destructures against:

1. `MonetaryAccountBank` — classic personal/business current accounts
2. `MonetaryAccountSavings` — (auto-)savings accounts, incl. VAT accounts
3. `MonetaryAccountJoint` — accounts shared with other bunq users
4. `MonetaryAccountLight` — the bunq "light"/free product account
5. `MonetaryAccountExternal` — an external account pulled in over open banking
   (carries `service` and an `open_banking_account` object)
6. `MonetaryAccountExternalSavings` — an external savings account over open
   banking (carries `service`, `savings_goal`)
7. `MonetaryAccountInvestment` — bunq's Birdee robo-investing product (carries
   `provider`, `birdee_investment_portfolio`, `amount_deposit_initial`)
8. `MonetaryAccountSwitchService` — account-switch/service migration wrapper
9. `MonetaryAccountCard` — a card-linked monetary account

(Source: the `components.schemas.MonetaryAccountListing.properties` keys and each
referenced schema in `swagger.json`, fetched 2026-08-02.)

None of the nine represents cryptocurrency. A case-insensitive search of the
whole spec finds the string "crypto" exactly once, and it is "asymmetric
cryptography" describing request signing — not a cryptocurrency. "kraken",
"bitcoin", and "ethereum" appear zero times.

The human-readable docs agree and are narrower still. The overview page
(https://doc.bunq.com/basics/bunq-api-objects/monetary-account, fetched
2026-08-02) lists only three "flavors" — Bank, Savings, Joint — and quotes:
"monetary accounts come in a few flavors—each with its own endpoint … •
MonetaryAccountBank … • MonetaryAccountSavings … • MonetaryAccountJoint". The
200-response description on the listing endpoint even says "Currently the only
MonetaryAccount type is MonetaryAccountBank" (from `swagger.json`), which is
stale marketing text but underlines that crypto is nowhere in scope. The docs
index (https://doc.bunq.com/, fetched 2026-08-02) mentions no crypto, no Kraken,
and no crypto endpoint anywhere.

Two of the nine types are easy to mistake for a crypto/securities surface and
are worth ruling out explicitly:

- `MonetaryAccountInvestment` is **not** crypto and not a securities-holdings
  feed. It is Birdee, a fiat-funded robo-advisor: its schema carries a single
  fiat `balance` (`Amount` = value + ISO-4217 currency), a `currency`, and a
  `birdee_investment_portfolio` reference — no per-instrument breakdown, no ISIN,
  no quantity, no per-security price. It cannot feed a `RawHolding` beyond a lump
  fiat number. (Source: `components.schemas.MonetaryAccountInvestment.properties`
  in `swagger.json`, fetched 2026-08-02.)
- `MonetaryAccountExternal` / `MonetaryAccountExternalSavings` are open-banking
  aggregation (PSD2), not crypto. They carry a `service` string and an
  `open_banking_account` object. (Source: those two schemas in `swagger.json`,
  fetched 2026-08-02.)

### 2. If crypto were exposed — denomination, quantity, buy/sell events

Not applicable: crypto is not exposed (Q1). There is no crypto wrapper type, so
there is no crypto balance to denominate, no quantity field, and no crypto
buy/sell event in the payments stream. The `payment` endpoint the adapter reads
(`src/lib/bunq/client.ts:188`) returns fiat `Amount` objects only.

One adjacent observation, **VERIFIED**: a crypto purchase settles as an ordinary
fiat debit on the user's bank account — bunq's help text says "The moment you buy,
the money is deducted from your bank account" (https://help.bunq.com/articles/bunq-crypto,
page dated Jul 31 2026, fetched 2026-08-02). So a crypto *buy* may appear in the
existing payment feed as a fiat outflow, but it carries no coin, no quantity, and
no price — it is indistinguishable from any other card/transfer spend except by
description text, and it tells you nothing about the resulting position.

### 3. If crypto is NOT exposed — what alternatives exist

**VERIFIED — an in-app statement export exists; there is no API and no
external-wallet path.**

- **In-app crypto statement export.** bunq's help center documents it verbatim:
  "download a statement with all your crypto transactions, and the balance at the
  beginning and end of the selected period … Go to your Profile → Accounting →
  Crypto under Statements → Choose the dates and format → Export statement"
  (https://help.bunq.com/articles/crypto-faq, page dated Jul 31 2026, fetched
  2026-08-02). The available file formats are not enumerated on that page
  ("choose the dates and format", formats not listed) — **UNCLEAR** whether it
  offers CSV, PDF, or both, and the exact columns are not documented. This is a
  manual, user-initiated download, not something credentials can pull
  unattended.
- **No public-API path**, per Q1.
- **No external-wallet withdrawal.** The help pages describe buy/hold/swap/sell
  entirely inside the app; selling "securely transfer[s] the money to your Bank
  Account" (fiat), and no on-chain withdrawal to an external wallet is documented
  (https://help.bunq.com/articles/crypto-faq and .../bunq-crypto, fetched
  2026-08-02). So there is no way to observe the position from an external
  wallet/explorer either.

### 4. bunq crypto ↔ Kraken — the documented relationship

**Model: white-label "Crypto-as-a-Service". User-side Kraken API access: not
documented (and inconsistent with the model).**

- **VERIFIED (vendor-primary):** bunq crypto runs on Kraken's white-label
  backend ("Kraken Embed"). Kraken's own case study frames Kraken as the
  infrastructure/compliance/custody provider and bunq as the customer-facing
  app — bunq's quote: Kraken provided "proven infrastructure, an optimized
  onboarding process, and fully compliant in-app crypto experience"
  (https://www.kraken.com/institutions/embed/case-study-bunq, no date stamp on
  page, fetched 2026-08-02).
- **VERIFIED (bunq support):** "To give you a secure crypto experience, we
  partner with Kraken", and setup requires the user to "Complete the verification
  flow for Kraken" — i.e. a Kraken-side KYC step happens, embedded in the bunq
  onboarding (https://help.bunq.com/articles/bunq-crypto, dated Jul 31 2026,
  fetched 2026-08-02). Custody sits with Kraken ("Your crypto is stored securely
  by Kraken, bunq's licensed and regulated partner" — surfaced from the same help
  center via search, 2026-08-02).
- **Does the user get their own Kraken account with usable Kraken API
  credentials? UNCLEAR — leaning no.** No primary source says the user receives
  standalone Kraken login or Kraken API keys. The relationship is white-label:
  the Kraken verification is embedded, the experience is "in-app", and nothing in
  bunq's or Kraken's documentation exposes a separate Kraken account the user
  could point Kraken's own API at. This is stated only in marketing, support, and
  case-study pages; it is **not in any developer documentation**. Whether an
  embedded-Kraken user can independently obtain Kraken API access is **not
  documented at** the pages above as of 2026-08-02 and would need to be tested
  against a live account.
- Launch/scope context is **SECONDARY** (news): bunq crypto launched Apr 2025 via
  Kraken Embed, ~300+ coins, initially six EEA countries, MiCA-compliant, with
  staking announced later (e.g. https://crypto.news/bunq-partners-with-kraken-to-launch-crypto-trading-services/
  and https://www.kraken.com/institutions/embed/case-study-bunq, fetched
  2026-08-02). Useful for framing only; none of it changes the API answer.

### 5. Preconditions for reading crypto (if it were possible)

- **VERIFIED:** using the bunq API for one's own automation requires a paid
  plan. "bunq Developers is available for our bunq Pro and bunq Elite users with
  Personal or Business accounts" (https://help.bunq.com/articles/bunq-developer-create-and-share-your-apps,
  dated Jul 31 2026, fetched 2026-08-02). bunq Pro is €9.99/month (surfaced from
  bunq.com plan pages via search, 2026-08-02; **SECONDARY** on the exact price).
  The app already assumes a real production key (`src/lib/bunq/adapters/bunq.ts`
  credential field, placeholder "sandbox_… or a production key").
- **Moot for crypto specifically:** no plan, key, or scope unlocks crypto over
  the API, because the API has no crypto surface at all (Q1). The precondition
  that actually matters is that the data is app-only.

---

## Priority 2 — future exchanges (Coinbase, Binance, Kraken)

Direct read-only exchange APIs are a genuinely different situation from bunq:
all three expose balances and executed fills to a read-only key. The one thing
none of them gives you is cost basis.

### 6. Coinbase (Advanced Trade / Coinbase Developer Platform)

Docs have moved to **docs.cdp.coinbase.com** (the old Pro / developers.coinbase.com
Advanced Trade content migrated here). All fetched 2026-08-02.

- **Auth — VERIFIED.** CDP API key (key name + private key) plus a short-lived
  (~120s) **JWT bearer token** per request, bound to the exact `METHOD host/path`
  via a `uri` claim. Key types: **Ed25519 (recommended)** or legacy ECDSA
  (ES256). No passphrase (that belonged to the retired Coinbase Pro API).
  (https://docs.cdp.coinbase.com/get-started/authentication/jwt-authentication)
- **Read-only keys — VERIFIED.** Keys carry three booleans: `can_view`,
  `can_trade`, `can_transfer`. Read-only = `can_view` only; confirmable via
  `GET /api/v3/brokerage/key_permissions`
  (https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/data-api/get-api-key-permissions).
- **Exposed read-only:** spot balances via `GET /api/v3/brokerage/accounts`
  (`available_balance`, `hold`) — VERIFIED. Fills via
  `GET /api/v3/brokerage/orders/historical/fills` (`price`, `size`, `commission`,
  `trade_time`, `side`, `product_id`, `order_id`, `trade_id`) — VERIFIED.
  **Staking/earn balances — UNCLEAR:** not documented as a distinct
  field/endpoint in the Advanced Trade surface. **Deposits/withdrawals —
  VERIFIED as a gap:** Advanced Trade has no deposit/withdrawal history endpoint
  (that lived in the older Coinbase App / v2 API, not verified this pass).
- **Cost basis — VERIFIED: no.** The fills schema carries execution price/size/fee
  only; no acquisition-price/per-lot field, and no cost-basis endpoint in the
  Advanced Trade catalog
  (https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/orders/list-fills,
  https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/rest-api).
- Access: free account + CDP key. Region/KYC read requirements **not documented**
  on the fetched pages.

### 7. Binance (Spot API)

Docs at **developers.binance.com** (old binance-docs.github.io redirects here;
source-of-truth mirror is the `binance/binance-spot-api-docs` GitHub repo). All
fetched 2026-08-02; the security page is stamped "Last modified: July 31, 2026".

- **Auth — VERIFIED.** API **key + secret** with request signing; schemes are
  **HMAC-SHA256**, RSA, or **Ed25519**. Key goes in header `X-MBX-APIKEY`; each
  signed call carries `timestamp` (+ optional `recvWindow` ≤ 60000ms) and a
  `signature` param.
  (https://developers.binance.com/docs/binance-spot-api-docs/rest-api/endpoint-security-type)
- **Read-only keys — VERIFIED (docs) / SECONDARY (portal labels).** Endpoints are
  typed NONE / USER_DATA / TRADE / USER_STREAM; reads need only USER_DATA. The
  portal "Enable Reading" vs "Enable Spot & Margin Trading"/"Withdrawals" toggles
  are described in support material (SECONDARY:
  https://support.binance.us/en/articles/9842812). A
  `GET /sapi/v1/account/apiRestrictions` endpoint reports the key's permissions.
- **Exposed read-only:** spot balances via `GET /api/v3/account` (`free`,
  `locked`) — VERIFIED. Fills via `GET /api/v3/myTrades` (`price`, `qty`,
  `quoteQty`, `commission`, `commissionAsset`, `time`, `isBuyer`, `isMaker`) —
  VERIFIED. Staking/earn is a **separate product API** under
  `/sapi/v1/simple-earn/*` (VERIFIED it is separate; the exact position-endpoint
  path is UNCLEAR — section exists, that sub-page didn't render). Deposits/
  withdrawals: `GET /sapi/v1/capital/deposit/hisrec` and
  `GET /sapi/v1/capital/withdraw/history` — VERIFIED (90-day default window).
  (https://developers.binance.com/docs/binance-spot-api-docs/rest-api/account-endpoints,
  https://developers.binance.com/docs/wallet/capital/deposite-history)
- **Cost basis — VERIFIED: no.** `myTrades` has execution price/qty/fee only; no
  cost-basis field or endpoint in Spot or Wallet docs.
- Access: free account + key. **Region (SECONDARY):** Binance.com global excludes
  US persons; Binance.US is a separate platform with its own docs and API.

### 8. Kraken (Spot REST)

Docs at **docs.kraken.com/api/docs/**. All fetched 2026-08-02; trade-history page
states "REST API v1.1.0".

- **Auth — VERIFIED.** API **key + secret**; two headers, `API-Key` and
  `API-Sign`, where `API-Sign = HMAC-SHA512(URI_path + SHA256(nonce + POST_data),
  base64_decode(secret))`, plus a monotonic `nonce` in the body. Private calls are
  POST under `/0/private/`. No passphrase, no OAuth.
  (https://docs.kraken.com/api/docs/guides/spot-rest-auth/)
- **Read-only keys — VERIFIED.** Granular per-category permissions; reads need
  "Query"-type perms (e.g. "Orders and trades — Query closed orders & trades")
  without "Create & modify orders" or "Withdraw funds".
  (https://docs.kraken.com/api/docs/rest-api/get-trade-history/)
- **Exposed read-only:** balances via `POST /0/private/Balance` (or `/BalanceEx`
  adding `credit`/`hold_trade`) — VERIFIED. Fills via
  `POST /0/private/TradesHistory` (`price`, `vol`, `fee`, `cost`, `time`, `type`,
  `pair`, `ordertxid`, `trade_id`, `maker`) — VERIFIED. Staking surfaces through
  the unified `POST /0/private/Ledgers` (`type=staking`, among trade/deposit/
  withdrawal/dividend/…) — VERIFIED. Deposits/withdrawals via `DepositStatus` /
  `WithdrawStatus` or the Ledgers filter — VERIFIED.
  (https://docs.kraken.com/api/docs/rest-api/get-account-balance/,
  https://docs.kraken.com/api/docs/rest-api/get-ledgers-info/)
- **Cost basis — VERIFIED: no.** `TradesHistory` has no per-lot acquisition
  field; `cost` is the trade's total quote value, and a `cprice` field exists only
  for margin position-closing trades, not spot basis
  (https://docs.kraken.com/api/docs/rest-api/get-trade-history/).
- Access: free account + key (verification gates funding/withdrawal, not Query
  reads). Region/KYC read requirements **not documented** on fetched pages.

### 9. What is common vs not common across the three

**Common (VERIFIED) — one read-shape is feasible:**

- Each offers a read-only permission tier covering balances + trade history
  without trade/withdraw rights (Coinbase `can_view`; Binance USER_DATA; Kraken
  "Query").
- Each exposes spot balances and executed fills with the fields needed to
  *reconstruct* basis: price, quantity, fee (+ fee asset), timestamp, side, and
  symbol/pair per fill. An interface of roughly `getBalances()` +
  `getFills(range)` maps onto all three.
- **None** exposes a native cost-basis / per-lot acquisition price. Basis, if
  wanted, must be computed from the fill + funding + (Kraken/Binance) staking
  ledger stream. This is the single most consistent finding and the sharpest
  contrast with how a broker's `RawHolding.costBasis` can arrive ready-made.
- All three are HTTPS REST and require secret-based signing; none offers a pure
  read path without a signed request.

**Not common (VERIFIED unless noted) — per-exchange handling is unavoidable:**

- **Signing:** Coinbase = short-lived JWT (Ed25519/ECDSA), URI-bound; Binance =
  query-string `signature` param + `X-MBX-APIKEY` + timestamp; Kraken =
  `API-Sign` HMAC-SHA512 over `path + SHA256(nonce+body)`. Three different
  implementations.
- **Pagination:** Coinbase = cursor (`cursor` + `has_next`); Binance = id-based
  (`fromId`, `limit ≤ 1000`); Kraken = offset (`ofs`, 50 rows/page) for trades,
  but cursor for deposit/withdraw status. Inconsistent even within Kraken.
- **Trade-history time windows:** Binance `myTrades` caps at a **24h** window per
  request (deposits/withdrawals 90 days); Kraken has no documented hard window
  but forces 50-row offset paging; Coinbase uses RFC3339 sequence timestamps with
  cursor paging and **no documented max window** (UNCLEAR). How far back history
  reaches is **not documented** on any of the three fills endpoints (UNCLEAR).
- **Symbol naming:** Coinbase `BTC-USD` (dash); Binance `BTCUSDT` (concatenated);
  Kraken `XXBTZUSD` legacy codes with `altname`/`wsname` variants — and Kraken
  uses **`XBT`** for Bitcoin, not `BTC`. A per-exchange symbol map is mandatory.
- **Staking/earn:** Coinbase — no documented earn endpoint (UNCLEAR); Binance —
  separate `/sapi/v1/simple-earn/*` API; Kraken — folded into the unified Ledgers
  feed.
- **Sub-accounts:** Coinbase = Portfolios (`portfolio_uuid`); Binance = a separate
  sub-account SAPI; Kraken = limited/institutional, not in the standard REST
  account pages. Different on all three.

---

## Priority 3 — price data

### 9a. Feeds usable by a self-hosted, non-commercial app

All fetched 2026-08-02.

- **Kraken public OHLC — VERIFIED.** `GET https://api.kraken.com/0/public/OHLC`
  is unauthenticated (`security: []`). Rate limits are an account-level "call
  counter" (Starter max 15 / −0.33/s up to Pro max 20 / −1/s); Kraken's guidance
  is ≤ 1 request/second for public calls (a hard per-endpoint OHLC number is **not
  documented**). WebSocket v2 exists in addition to REST (SECONDARY — page not
  fetched this pass).
  (https://docs.kraken.com/api/docs/rest-api/get-ohlc-data — "REST API version
  1.1.0"; https://docs.kraken.com/api/docs/guides/spot-rest-ratelimits/)
- **Binance public klines — VERIFIED.** `GET /api/v3/klines` needs no key; a
  dedicated no-auth market-data host exists (`data-api.binance.vision`, "serve
  only public market data"). Live `exchangeInfo` (fetched 2026-08-02) reports
  REQUEST_WEIGHT = **6,000 / minute** per IP (klines weight 2 → ~3,000 calls/min);
  429 on breach, 418 IP-ban on repeat. WebSocket kline streams via
  `data-stream.binance.vision`.
  (https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints,
  .../faqs/market_data_only — "Last modified July 31, 2026")
- **CoinGecko — VERIFIED.** A genuinely free **Demo** tier needs a free API key
  (`x-cg-demo-api-key`), no credit card. Limits: **100 calls/min, 10,000
  calls/month**. REST/JSON only; **no WebSocket documented**.
  (https://www.coingecko.com/en/api/pricing,
  https://docs.coingecko.com/docs/common-errors-rate-limit)
- **CoinMarketCap — VERIFIED.** Free **Basic** tier needs a signed-up key;
  **15,000 monthly credits, 50 req/min**. REST only, **no WebSocket documented**.
  (https://coinmarketcap.com/api/pricing/)

### 10. Historical daily OHLC — depth, granularity, limits

This is where the free feeds diverge most, and it bears directly on the app's
daily-bar assumption.

- **Binance klines — VERIFIED (granularity) / UNCLEAR (earliest date).** Intervals
  include `1d`, `3d`, `1w`, `1M`. `limit` default 500, **max 1000** per request;
  page with `startTime`/`endTime` (inclusive ms) to walk history back to each
  symbol's listing. The endpoint does not document how far back data goes or any
  free cap (UNCLEAR); full bulk history is published separately at
  `data.binance.vision` (SECONDARY, not fetched). Strongest free option for deep
  daily history.
  (https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints)
- **Kraken OHLC — VERIFIED, and this is a hard limit.** Daily = `interval=1440`,
  but the reference states: "Returns up to **720** of the most recent entries
  (older data cannot be retrieved, regardless of the value of `since`)." So ~720
  daily bars (~2 years) maximum, and deep history is impossible via this endpoint.
  Also: "The last entry in the OHLC array is for the current, not-yet-committed
  timeframe" — the newest bar is provisional.
  (https://docs.kraken.com/api/docs/rest-api/get-ohlc-data)
- **CoinGecko — VERIFIED, with a nuance.** `/coins/{id}/ohlc` `days` ∈
  {1,7,14,30,90,180,365,max}, but candle granularity auto-coarsens on free ("31
  days and beyond: 4 days"); true `interval=daily` is **paid-only**. For daily
  closes on free, `/coins/{id}/market_chart` gives auto-daily, but the free/Demo
  tier is capped at **365 days**; deep history and `interval=daily` require paid.
  Freshness: the last completed UTC day is available 00:35 UTC.
  (https://docs.coingecko.com/reference/coins-id-ohlc,
  https://www.coingecko.com/en/api/pricing)
- **CoinMarketCap — VERIFIED: free tier has no historical OHLCV.**
  `/v2/cryptocurrency/ohlcv/historical` (supports `interval=daily`) requires at
  minimum the Builder plan ($29/mo, 3 years); the free Basic tier is latest/live
  only. Per-request date-range caps **not fully documented**.
  (https://coinmarketcap.com/api/pricing/,
  https://coinmarketcap.com/api/documentation/guides/get-historical-price-data)

Summary against the app's need (daily bars for returns/drawdown/volatility, no
commercial licence): **Binance** klines give the deepest free daily history;
**Kraken** is capped at ~720 daily bars; **CoinGecko** free at 365 days;
**CoinMarketCap** free gives no history at all.

### 10a. Terms of service for personal, self-hosted, non-commercial use

- **CoinGecko — VERIFIED: permitted, with duties.** API ToS "Last Updated 5 Sept
  2025" (https://www.coingecko.com/en/api_terms). Attribution is mandatory (4.3):
  "you shall duly attribute ownership of the CoinGecko API to CoinGecko by
  displaying prominently the message 'Powered by CoinGecko' … no smaller than font
  size 10." Caching is allowed with conditions (6.1.1: "refresh the cache at least
  every 24 hours"; 6.1.2 encrypt stored data; 6.1.4 delete on termination). No
  redistribution/resale (4.1.6).
- **CoinMarketCap — VERIFIED (main ToS) + gap.** ToS "Last Updated 24 Nov 2025"
  (https://coinmarketcap.com/terms/): 2.1 "The Service is strictly for your
  personal, non-commercial use unless you enter into a separate agreement"; 4.4
  no commercial use; 5.1(b) no aggregating content "for the purpose of making it
  available to any third party"; 5.1(d) no scraping. A self-hosted personal app on
  a free key fits 2.1; redistribution is barred. The dedicated API personal user
  agreement (pro.coinmarketcap.com/user-agreement-personal/) **could not be
  retrieved** (JS shell), so its caching/attribution clauses are not quotable from
  primary — **UNCLEAR**.
- **Kraken — VERIFIED.** Global Terms "Last Updated July 01, 2026"
  (https://www.kraken.com/legal/global-terms): use is "only for your own benefit";
  you may not "license, sublicense, sell, resell … distribute or otherwise
  commercially exploit or make available to any third party Our Content"; and may
  not "develop any third-party applications that interact with Our Content without
  our prior written consent." A personal self-hosted reader fits "own benefit";
  redistribution is barred. No attribution clause found; caching for personal use
  **not addressed** (UNCLEAR). Note the last clause: third-party apps against
  Kraken content nominally want written consent.
- **Binance — UNCLEAR.** The developer API Terms page
  (https://developers.binance.com/docs/binance-spot-api-docs/PROD-TERMS-OF-USE) is
  a pointer to the general Product Terms (https://www.binance.com/en/terms) and
  contains no data-use clause itself. The personal-use / redistribution / caching
  terms for market data are **not quotable from the developer-docs primary pages
  as of 2026-08-02**; they defer to the general terms, which should be read
  directly before relying on Binance data.

### 11. Identity — is there an ISIN-equivalent for a coin?

**VERIFIED: no universal cross-source standard exists. Each aggregator has its
own proprietary stable ID, and they do not interoperate.**

- **CoinGecko coin id** — stable lowercase string (`bitcoin`, `ethereum`), from
  `/coins/list` (with `include_platform=true` for per-chain contract addresses);
  shown as "API ID" on each coin page.
  (https://docs.coingecko.com/reference/coins-list)
- **CoinMarketCap UCID** — permanent numeric id (`1` = BTC). CMC's standards doc:
  "Using CoinMarketCap IDs is always recommended as not all cryptocurrency symbols
  are unique."
  (https://pro.coinmarketcap.com/api/documentation/guides/standards-and-conventions)
- The two are not accepted by each other; there is no crypto ISIN. A mapping table
  must be maintained by whoever consumes more than one source.

**Practical identity key and what breaks it — VERIFIED.** The only robust
per-source key is the aggregator's own id; do not key on ticker symbol. Exchange
pair symbols (`BTCUSDT`, `XXBTZUSD`, `BTC-USD`) are exchange-specific and do not
interoperate. What breaks a symbol-based key, per CMC's Standards & Conventions
(fetched 2026-08-02):

- Same ticker, different asset — "not all cryptocurrency symbols are unique"; on
  collision the API "defaults to whichever has the highest market cap".
- Fiat/crypto collision — a symbol "defaults to fiat currency if a crypto symbol
  matches a supported fiat code".
- Rebrands/renames — "symbols can change during rebranding events"; the numeric
  id persists, the symbol does not.
- Wrapped/bridged tokens — distinct assets with distinct ids (WBTC ≠ BTC).
- Delistings — the id persists even after delisting, while symbols may be reused.
- Cross-chain contract ambiguity — the same token has different contract addresses
  per chain; an address is unambiguous only when qualified by its chain
  (CoinGecko exposes this via `include_platform`).

---

## What this means for khipu

Constraints only — not a design.

**For the source-adapter port (`src/lib/sources/types.ts`).**

- bunq cannot contribute crypto through the `api` transport. Its `holdings`
  capability is already `false` (`src/lib/sources/adapters/bunq.ts`), and nothing
  in the API changes that for crypto specifically. A crypto buy may appear in the
  existing `payment` feed as an unremarkable fiat outflow, carrying no
  `securityIsin`, `quantity`, or `pricePerShare`.
- The only bunq-native crypto data is a hand-downloaded statement. That fits the
  existing `csv`/`pdf` transport shape (a file the user exports), not the `api`
  one — but the file's exact format and columns are undocumented, so whether it is
  parseable is unverified.
- A direct-exchange adapter (Coinbase / Binance / Kraken) is a different transport
  than any existing adapter: read-only, key+secret, but with per-request *signing*
  (JWT / HMAC-SHA256 / HMAC-SHA512) that the bunq client's RSA-signing model does
  not resemble. All three fit a read-only key and expose balances + fills, so the
  `RawHolding` (shares/marketValue) and trade-`RawTransaction`
  (securityIsin/quantity/pricePerShare) shapes are broadly reachable — with the
  caveat below on cost basis and identity.
- Cost basis is not available from any of the three exchange APIs. `RawHolding.costBasis`
  and `RawTransaction` cost fields would have to be reconstructed from the fill
  stream, or left undefined — the same honesty the port already applies to
  broker exports that carry no prices.
- One adapter *interface* can plausibly target "balances + fills" across the three
  exchanges, but signing, pagination, time-window limits, symbol naming, staking,
  and sub-accounts differ enough that per-exchange bodies are unavoidable.

**For the price-provider port (`src/lib/prices/types.ts`).**

- The port's core invariants hold for crypto: a quote still carries its currency,
  and resolution is still separate from pricing. But its ISIN-keyed identity model
  does not: crypto has no ISIN and no cross-source standard. Resolution for crypto
  would be keyed on an aggregator id (CoinGecko id or CMC UCID) plus a per-source
  symbol map, and symbol-only joins are unsafe (same-ticker collisions,
  wrapped/bridged tokens, rebrands, cross-chain addresses).
- Provider choice interacts with the daily-bar depth below and with ToS: CoinGecko
  free permits self-hosted use but requires a visible "Powered by CoinGecko"
  attribution and ≤24h cache refresh; CMC free is personal/non-commercial-only and
  has no history; Kraken permits "own benefit" use but nominally wants written
  consent for third-party apps; Binance's market-data terms are not quotable from
  primary and defer to the general terms.

**For the daily-bar assumption (`src/lib/performance.ts`, `src/lib/returns.ts`).**

- Daily crypto OHLC exists, but deep free daily history is uneven. Binance klines
  reach back to listing date (deepest free); Kraken public OHLC is capped at ~720
  daily bars (~2 years) and cannot return more regardless of `since`; CoinGecko
  free caps at 365 days; CoinMarketCap free has no history. A single free provider
  may not cover the app's `DEFAULT_HISTORY_FROM` (2016-01-01) window
  (`src/lib/prices/sync.ts`).
- Crypto trades every day including weekends, unlike the equity/FX series the app
  currently aligns on. The existing "walk backwards to the last rate on/before a
  date" logic in `toBase` tolerates gaps, but a 7-day crypto week against a
  5-day-week FX/price series is a calendar mismatch the daily-close assumption has
  not had to handle before.
- Kraken's newest OHLC bar is explicitly provisional ("current, not-yet-committed
  timeframe"), so the last row of a daily pull is not a settled close.

## Open questions (could not be answered from primary sources)

- **bunq crypto statement file format and columns.** Whether the in-app export is
  CSV or PDF, and what fields it carries (coin, quantity, price, fiat value,
  timestamps), is not documented. Requires a live bunq account with crypto enabled
  to download a sample and inspect it.
- **Whether an embedded-Kraken (bunq) user can obtain independent Kraken API
  access.** Not documented anywhere; the white-label model implies no, but it is
  only confirmable by testing a live bunq-crypto account against Kraken's own
  onboarding.
- **Coinbase staking/earn balance retrieval** — not documented in the Advanced
  Trade surface; needs the Coinbase App / v2 API or a live account to confirm.
- **Coinbase deposit/withdrawal history** — lives in the older v2 API, not
  verified this pass.
- **Binance Simple Earn exact position/balance endpoint path** — the section
  exists but the specific sub-page did not render.
- **Exchange fills "how far back" limits** — none of the three documents an
  explicit historical cutoff on its fills endpoint; only testable against a real
  account with old trades.
- **Binance market-data ToS for personal/self-hosted use** — the developer ToS is
  a pointer only; the general Product Terms (binance.com/en/terms) must be read
  directly.
- **CoinMarketCap API personal user agreement** — the dedicated agreement page
  would not render to a fetcher; its caching/attribution clauses need reading in a
  browser at key sign-up.
