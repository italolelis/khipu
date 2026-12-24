# Open Banking (PSD2 account information) for bunq and Trade Republic — primary-source research

What this is: a fact-finding pass on whether Khipu could read its two sources
(bunq, through its API, and Trade Republic, through its CSV) through a
trustworthy, read-only PSD2 Aggregator instead, done against the sources that own
each claim. It lays out options and what each costs. It does not design the
feature; the decisions taken from it are in [§ Decisions](#decisions-2026-10-15)
and in ADR-0015, ADR-0016 and ADR-0017.

Researched 2026-10-14. Every page was fetched that day unless a date is given.
Pages that render client-side were read through a headless browser, and the
extracted text was read in full rather than summarised.

## Summary: the findings that change scope

1. **Trade Republic cannot be replaced by PSD2; the CSV stays.** PSD2
   account-information access covers payment accounts only, and nothing in the
   regulatory text or Trade Republic's own TPP guide offers a securities
   depot, positions or ISINs. Worse, Enable Banking's market page says that as
   of August 2026 Trade Republic's PSD2 API returns only amount, currency and
   booking date per transaction: no description, counterparty or type. The
   adapter's classification (buy, dividend, interest, tax) and every
   description-based rule would have nothing to read. Consent is 90 days.
2. **bunq's direct API cannot be scoped read-only.** bunq's docs say a
   production API key "can be used to control your bank account and make
   payments", and OAuth's default scope includes payments. A read-only role
   exists only for PSD2-licensed providers, who need an eIDAS QSeal. For an
   individual, that means going through a licensed AISP.
3. **Enable Banking "restricted production" is the one viable Aggregator.** It is
   free and its terms allow personal use by a private individual. But every
   account must be whitelisted by hand in its Control Panel before the API will
   return it, which is outside Khipu. Its terms also forbid reading accounts
   that do not belong to the Control Panel user, so each Khipu user would need
   their own Enable Banking application and key.
4. Session and account IDs change on every re-authorisation (match on
   `identification_hash`). Unless the user is actively requesting, regulation
   allows 4 fetches per 24 hours, which is exactly Khipu's 6-hour cadence. Full
   history is typically available only for about an hour after consent.
5. GoCardless Bank Account Data has closed to new signups. Tink, TrueLayer,
   Salt Edge, Yapily and Plaid (EU) are business products. finAPI sells an
   "own use" tier at a flat monthly fee.

## Decisions (2026-10-15)

Taken in a grilling session against this research. The reasoning is in the ADRs;
this is the index. Words in **bold** are in `GLOSSARY.md`.

- **The goal is reach**: more banks through one integration, for more people than
  a single reader. Not, as first framed, only a read-only bunq.
- **Enable Banking, in free restricted mode, is the first Aggregator**, behind a
  port so a second can replace it (ADR-0016). finAPI "own use" is rejected (option
  E).
- **Each user brings their own Aggregator application**, set in Settings as the
  OpenRouter key is. That is what the free terms allow for any number of Members
  (ADR-0016).
- **Every bank listed for the reader's country is offered**; what the first fetch
  returns is measured, and what is missing is stated plainly (ADR-0016).
- **Trade Republic stays wholly on its CSV** (options C and D closed). Through the
  Aggregator, every buy would count as discretionary spending and the cash would
  appear twice. Revisit when Enable Banking's Germany page stops saying Trade
  Republic sends amounts and dates only (ADR-0016).
- **The CSV adapters stay.** Per bank, the reader chooses the **Route**.
- **bunq moves to the Aggregator**, and a reader's API key is revoked at bunq, only after
  four pass conditions hold, including a read-only comparison over two weeks
  (ADR-0016).
- **Accounts belong to their Source**, keyed on the IBAN where the bank states one,
  and **each Route owns the days it delivered**. Rows from different Routes are
  never matched (ADR-0015). This answers § 7's duplicate-account and
  continuity points.
- **Transfers between your own accounts** are recognised by the counterparty IBAN
  where present. Otherwise they are stated and left to Rules, never paired
  automatically (ADR-0016).
- **A Connection resting on a Consent can be `expired`**, a fourth state (ADR-0016).
- **Syncing is the reader's act**, for every Connection, so § 7's four-a-day point
  no longer arises (ADR-0017).
- **The product says "connect your bank"** and names the Aggregator only on its
  setup card in Settings. The privacy policy and DPA name it.
- **Decided 2026-12-09** (ADR-0016 amended): running cost is a fifth bunq condition;
  a Consent is its own record beside the Connection; booked rows only, ids per
  ADR-0015; tests against a fake of the port. Plaid is the US candidate, not
  an EU one. Build order: roadmap § 3.3a (spike, Node runtime
  upgrade, ADR-0017, the port, ADR-0015, bunq comparison, switch).
- **The spike** (decided 2026-12-09) ships the Enable Banking mapper as production
  code with unit tests over invented fixtures built from the OpenAPI spec; the
  script around it runs twice, against the Mock ASPSP and then against the
  maintainer's bunq in restricted mode. It writes nothing to any database. Raw
  responses stay in a scratch directory and are never committed; it prints a
  structural summary (fields, presence rates, enum values, no values), the rows
  mapped and refused by reason, and the balance types seen. No callback route: the
  redirect points at an HTTPS URL Khipu does not serve and the `code` is pasted
  from the address bar. Continuity with bunq's stored ids is left to the two-week
  comparison on the homelab, where both Routes are live; the local database is
  stale.
- **Open questions for Enable Banking**: whether the account whitelist survives a
  re-authorisation, and what a paid tier would cost.

## Candidate options, as weighed before the decisions

| | What | Gains | Costs |
|---|---|---|---|
| A | Keep both as they are | Nothing to build. TR depot, trades and dividends stay complete | bunq key is not read-only, only Khipu's promise. No consent flow to build |
| B | Enable Banking for bunq only; TR stays CSV; bunq key kept or dropped | Read-only bunq. Re-consent every 180 days | Whitelisting outside Khipu. New consent flow, state and key storage. Duplicate-account and id-continuity risk against the existing `bunq` rows |
| C | B, plus Trade Republic's cash balance through Enable Banking next to the CSV | A balance the bank reports, to check the CSV-derived one against | 90-day re-consent for one figure. Second source for the same cash account, so the duplicate risk applies |
| D | Enable Banking for both, drop the TR CSV | One mechanism | Loses depot, trades, dividends and all descriptions. Not supportable under "never show a number you cannot defend" |
| E | finAPI "own use" | Vendor says securities accounts are reachable, via scraping where no XS2A or FinTS exists | EUR 200 a month. TR and bunq coverage not verified. A scraper path means giving a vendor the bank login |

GoCardless, Tink, TrueLayer, Salt Edge, Yapily and Plaid are not options (§1.9).

## Confidence convention

- **VERIFIED**: a primary source (the vendor's own docs, terms or page, the EU
  legal text, the EBA register) states it directly. The link is given.
- **UNVERIFIED**: the primary source is silent, unreachable or ambiguous, or only
  a third party says it. The reason is given. The gap is the finding.

---

## 1. Aggregators open to an individual self-hosting in the EU

### 1.1 Enable Banking, restricted production

- **VERIFIED** Activation: register a *production* application in the Control
  Panel, press "Activate by linking accounts", authorise at the bank, and the
  app becomes "active in restricted mode". "Using restricted applications you
  can only fetch data from accounts linked to the application." The state lasts
  "until an agreement has been signed"
  ([linked accounts](https://enablebanking.com/docs/api/linked-accounts/)).
- **VERIFIED** Linking is not a session: "This process won't handle
  authorization on behalf of the app. Access needs to be authorized through API
  ... This applies even when using the same account." So there are two steps
  per bank, a whitelist in the Control Panel and then `POST /auth` from Khipu
  (same page).
- **VERIFIED** Unlinked accounts are silently dropped: the backend "compares
  the accounts retrieved from the ASPSP upon authorisation against the accounts
  you linked ... any other accounts will be stripped from the response", so an
  unlinked account yields an empty list
  ([FAQ](https://enablebanking.com/docs/faq/)).
- **VERIFIED** Cost: "Use of the Control Panel and the API under these Terms is
  free of charge ... No fees will be applied retroactively without prior
  notice" ([Terms of Service](https://enablebanking.com/terms/), last updated
  January 9, 2026). Paid pricing is volume-based, by contract.
- **VERIFIED** Governing terms: production use "is limited to Linked Accounts
  and is available solely for evaluation purposes or for the personal use of
  private individuals". No right is granted for "accessing account information
  that does not belong to the Control Panel user who associated the Linked
  Accounts", nor to "grant any right to access or use ... the API to any third
  party" (same Terms, *Restriction of Use*).
- **VERIFIED** The same Terms say: the service is "AS IS"; Enable Banking "may
  modify or discontinue any functionality at any time"; it may terminate access
  at any time for misuse or "other high-risk behaviour"; liability is capped at
  EUR 100; Finnish law applies with arbitration in Helsinki.
- **UNVERIFIED** "The number of Linked Accounts per Application may be limited"
  (Terms), but no number is published.
- **UNVERIFIED** Whether Khipu's unattended sync counts as "automate usage in an
  abusive manner" or falls under the clause against "bots, spiders, web
  crawlers ... or other automated devices". The clauses read as boilerplate,
  and an API is meant to be called by programs, but Enable Banking does not say
  so. This is a question for the maintainer or for Enable Banking.
- **VERIFIED** Registration asks for a name and whitelisted redirect URLs. A
  production application also takes a description, data-protection email,
  privacy URL and terms URL
  ([Control Panel guide](https://enablebanking.com/docs/api/control-panel/),
  [reference](https://enablebanking.com/docs/api/reference/)). In restricted
  mode these "are not checked" (FAQ).

### 1.2 Consent validity

- **VERIFIED** `valid_until` may not exceed `maximum_consent_validity` (seconds,
  per bank, from `GET /aspsps`). "For the majority of ASPSPs, this value
  corresponds to 180 days." Consent is renewed only when it ends, with no
  separate refresh step. Enable Banking refreshes the bank-side tokens itself
  (FAQ, *How long is session validity?*).
- **VERIFIED** From Enable Banking's own public bank list: bunq is 15,552,000 s
  (180 days), Trade Republic is 7,776,000 s (90 days)
  ([list](https://enablebanking.com/api/aspsps); see §4).
- **VERIFIED** The legal basis for re-consent: since the 2022 amendment, banks
  must apply strong customer authentication when "more than 180 days have
  elapsed" since the last one through the AISP (RTS Art. 10a(2)(b),
  [Reg. 2022/2360](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32022R2360)).
  Trade Republic's guide still says "PSD2 caps recurring consents at 90 days"
  ([TPP guide v2](https://assets.traderepublic.com/assets/files/TPP_API_Guide_v2.pdf)),
  so its 90 days is the bank's own setting.
- **VERIFIED** Sessions can end early: "The ASPSP does not support multiple
  authorisation sessions for one PSU (end user); i.e. authorising a new session
  will expire a previous one", or the bank requires "a yearly KYC survey". The
  error is `EXPIRED_SESSION` with 401 (FAQ).
- **UNVERIFIED** Whether bunq or Trade Republic expire the old session when a
  new one is authorised.

### 1.3 Re-authorisation

- **VERIFIED** "The session ID will be different. The account IDs assigned by
  the Enable Banking API will also be different." `uid` "is valid only until the
  session ... is in the AUTHORIZED status". Match across sessions on
  `identification_hash`, "a stable identifier for an account across different
  sessions and even different users", or on IBAN, masked PAN or BBAN (FAQ;
  reference, `AccountResource`).
- **VERIFIED** `identification_hash` derives from the account number. Accounts
  with several numbers carry `identification_hashes`, and "not all of these
  hashes can be used to uniquely identify an account" (reference).
- **UNVERIFIED** Whether the Control Panel whitelist survives re-authorisation,
  and what it is keyed on. Nothing published says.

### 1.4 Background fetches, history, signing

- **VERIFIED** Rate rule: "many ASPSPs have the limit of 4 times a day for data
  fetches when PSU ... is not online". Background versus online is decided by
  the absence or presence of `Psu-*` headers. A 429 `ASPSP_RATE_LIMIT_EXCEEDED`
  in the background cannot be avoided: "continue data fetching after 6 hours".
  Headers should be sent only when a person triggers the fetch (FAQ).
- **VERIFIED** The regulation behind it: an AISP may access "whenever the payment
  service user is actively requesting such information" or, otherwise, "no more
  than four times in a 24-hour period, unless a higher frequency is agreed ...
  with the payment service user's consent"
  ([RTS 2018/389 Art. 36(5)](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32018R0389)).
- **VERIFIED** Depth: "at least one year" at most banks, two to three years or
  more at many. But "full history is typically available only for a short period
  ... around one hour" after authorisation, after which many banks "restrict
  access to transaction data to just the past 90 days". `strategy=longest`
  fetches the earliest available (FAQ).
- **UNVERIFIED** The depth at bunq and Trade Republic. Enable Banking publishes
  none; its per-bank "Data Insights" needs a login.
- **VERIFIED** JWT: RS256, header `kid` = application id, claims `iss`
  `enablebanking.com`, `aud` `api.enablebanking.com`, `iat`, `exp`. Maximum
  lifetime is 24 hours
  ([quick start](https://enablebanking.com/docs/api/quick-start/), FAQ). The key
  is generated in the browser, or you generate it externally and register only
  the public key (Control Panel guide).
- **VERIFIED** The JWT "only identifies the application ... With one
  authorisation token you are able to access all account information sessions"
  (FAQ), so the private key is the master credential for every linked session.

### 1.5 Redirect URL

- **VERIFIED** Redirect URLs are whitelisted at registration. The callback
  receives `code`, `state`, `error` and `error_description`, and the `code` is
  exchanged at `POST /sessions`. The error `REDIRECT_URI_NOT_ALLOWED` exists
  (reference).
- **UNVERIFIED** Whether http, localhost or a non-public host is allowed. Enable
  Banking's docs do not say. Third-party guides say production requires https,
  the sandbox allows http, and the URL "does not have to be public"
  ([Firefly III](https://docs.firefly-iii.org/tutorials/data-importer/eb/)).
  Those are secondary sources, so this stays open for the spike.

### 1.6 Does Enable Banking store the data?

- **VERIFIED** "Your payment account data flows through Enable Banking API and
  won't be registered there." What it does register is "your PSU authentication
  tokens and consent ID"
  ([end-user terms](https://tilisy.enablebanking.com/terms), last updated March
  8, 2024).
- **VERIFIED** It "does not store, cache, or process data for any purpose other
  than delivering it to the application", and does not store the account
  information (FAQ).
- **UNVERIFIED** Retention of tokens, consent records and the Control Panel
  "request logs", which show session and account ids. Nothing published.
- **VERIFIED** The Control Panel privacy notice (March 17, 2025) covers site and
  Control Panel users only ("Personal data is retained indefinitely"). It is not
  a policy for the account-data path
  ([privacy](https://enablebanking.com/privacy)).

### 1.7 Related facts

- **VERIFIED** End users can review and revoke consents at
  `enablebanking.com/data-sharing-consents/` (FAQ), so a connection can be
  revoked outside Khipu (`REVOKED` is a session status).
- **VERIFIED** `DELETE /sessions/{id}`: "bank consent will be closed
  automatically if possible". `GET /sessions/{id}` reports a status (reference).

### 1.8 GoCardless Bank Account Data

- **VERIFIED** GoCardless's own page says: "New signups for Bank Account Data
  are currently disabled"
  ([page](https://bankaccountdata.gocardless.com/new-signups-disabled)).
- **UNVERIFIED** When that began, and whether existing accounts continue. Only
  third parties say July 2025 and "existing users keep working".

### 1.9 The other Aggregators

| Aggregator | Open to an individual? | Source |
|---|---|---|
| Tink | No self-serve. A production app needs sales contact and "the Know Your Business process". **VERIFIED** | [docs](https://docs.tink.com/resources/getting-started/set-up-your-account) |
| Plaid (EU) | No. For EU or UK customers "only Custom plans are offered", and the free Trial is US/Canada only. **VERIFIED** | [billing](https://plaid.com/docs/account/billing/) |
| Yapily | Not directly. Live access needs your own AISP/PISP licence, or "Yapily Connect" for unregulated entities. Individuals are neither named nor excluded. **UNVERIFIED** | [registration](https://docs.yapily.com/getting-started/integration-setup/registration) |
| Salt Edge | Real banks need "Test" status, then Live after Account Manager checks, two-factor, End User License Terms. Individuals not mentioned. **UNVERIFIED** | [docs](https://docs.saltedge.com/account_information/v5/) |
| TrueLayer | No statement on individuals found. **UNVERIFIED** | [docs](https://docs.truelayer.com/docs/data-api-basics) |
| finAPI | Yes, paid: "Access for own use (max. 10 own accounts)", EUR 200 monthly flat. "Customers with personal use only do not legally require a PSD2 licence." **VERIFIED** Whether it covers bunq or Trade Republic is **UNVERIFIED** | [prices](https://www.finapi.io/en/prices/) |

The Plaid support article returned 403, so pricing was taken from Plaid's docs
instead.

## 2. Trust criteria

Only Enable Banking is viable on cost and access, so only it is assessed.
finAPI's licensing and hosting were not assessed.

- **VERIFIED** Regulatory status: Enable Banking Oy is a registered Account
  Information Service Provider, supervised by FIN-FSA (Finland), registered
  2020-06-12, service "8. Account information services", passported to
  Netherlands and Germany among others
  ([EBA register](https://euclid.eba.europa.eu/register/pir/view/PSD_AISP/FI_FIN_FSA!29884997);
  the register disclaims legal significance, and the national register governs).
- **VERIFIED** Controller: under Enable Banking's own AISP authorisation it "is
  also the data controller", and the app is a controller of what it receives
  ([knowledge base](https://enablebanking.com/knowledge-base)).
- **VERIFIED** ISO/IEC 27001:2022, certificate 241.2464, issued by UAB Sertika,
  scope "software development, maintenance, delivery, and provision of cloud
  services and interfaces for Open Banking aggregation", **valid until
  2026-11-02**, 19 days after this research
  ([certificate](https://enablebanking.com/ISO27001_CERT_2464_SERTIKA_EN.pdf)).
- **UNVERIFIED** A renewal. None was published yet.
- **UNVERIFIED** SOC 2. No claim found anywhere.
- **VERIFIED** Hosting, stated for the "TPP Infrastructure as a Service" product:
  GCP in Belgium, Netherlands and Finland, backups on AWS S3 in Stockholm and
  Frankfurt, TLS 1.2+ and AES-256 at rest
  ([risk management](https://enablebanking.com/docs/tpp/operational-risk-management/)).
- **UNVERIFIED** That the shared default environment, which restricted mode
  uses, is hosted the same way. The page is about dedicated TPP environments.
- **UNVERIFIED** Sub-processors for the API data path. The privacy notice lists
  Google Cloud EMEA, AWS EMEA, Netlify (US), HubSpot, Squarespace, Algolia,
  Google Analytics and Twilio SendGrid, but for the website and Control Panel
  only.

## 3. PSD2 scope: payment accounts only

- **VERIFIED** [Directive 2015/2366](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32015L2366):
  Art. 4(12), "'payment account' means an account held in the name of one or
  more payment service users which is used for the execution of payment
  transactions". Art. 4(16), an account information service provides
  "consolidated information on one or more payment accounts". Annex I(8) lists
  the service.
- **VERIFIED** Art. 67(1) gives the user the right to use those services, which
  "shall not apply where the payment account is not accessible online". Art.
  67(2)(d) binds the provider to "access only the information from designated
  payment accounts and associated payment transactions".
- **VERIFIED** The test, per the Commission's answers in EBA Q&As
  [2018_4272](https://www.eba.europa.eu/single-rule-book-qa/qna/view/publicId/2018_4272)
  and [2019_4856](https://www.eba.europa.eu/single-rule-book-qa/qna/view/publicId/2019_4856),
  as interpreted in CJEU C-191/17: "The account should allow for sending and
  receiving funds, including to and from a third party. Also, transactions
  should be made directly from the account without the use of an intermediary
  account."
- **UNVERIFIED** as a stated rule: that securities depots are out of scope. No
  text in the Directive, RTS or Q&As names securities accounts. The conclusion
  follows from the definition, because a depot executes no payment transactions.
  Art. 3(i) separately excludes payment transactions "related to securities asset
  servicing, including dividends", from the Directive.
- **VERIFIED** The proposal that would reach beyond payment accounts, the
  Financial Data Access regulation (2023/0205(COD)), is "Blocked", with Council
  as the blocking institution, as of 20/09/2026
  ([EP Legislative Train](https://www.europarl.europa.eu/legislative-train/theme-an-economy-that-works-for-people/file-open-finance-framework)).
  Its scope was not re-read in this pass.

## 4. Coverage of the two banks

- **VERIFIED** Enable Banking's `GET /aspsps` requires a JWT (reference). The
  same list is public at the JSON endpoint behind its "Integrated ASPSPs" page,
  [`enablebanking.com/api/aspsps`](https://enablebanking.com/api/aspsps) (2,758
  entries). That endpoint is undocumented and may change.
- **VERIFIED** bunq: listed for 29 countries including NL and DE, personal and
  business, `beta: false`, 180-day consent, `required_psu_headers:
  ["psu-user-agent"]` (list above).
- **VERIFIED** Trade Republic: listed for 19 countries including DE and NL,
  personal and business, `beta: true`, 90-day consent (list above).
- **UNVERIFIED** Which account types Enable Banking exposes at either bank
  (bunq savings, joint, sub-accounts; the Trade Republic depot). The list and
  docs do not say. bunq's own AISP page says an AISP may read "legal name, IBAN,
  nationality, card validity data, transaction history, account balance"
  ([bunq PSD2 AISP](https://doc.bunq.com/psd2/account-information-service-provider-aisp)).
- **VERIFIED** Trade Republic has a PSD2 interface: accounts, account details
  (IBAN, currency, holder name, product type), balances, and booked transactions
  only. It needs an eIDAS QSeal, so it is closed to individuals directly. There
  is no securities, positions or ISIN endpoint, and the word depot does not
  occur in the guide (TPP guide v2, © 2026).
- **VERIFIED** "As of August 2026, the PSD2 API provided by the bank only
  provides the following transaction data: amount, currency and booking date.
  Providing additional descriptive data is not on the bank's current roadmap.
  Limitation applies to all countries"
  ([Enable Banking, Germany](https://enablebanking.com/docs/markets/de/)).
- **UNVERIFIED** Whether the depot is returned by Trade Republic's accounts
  endpoint. The guide says "every account covered by the active consent" and
  names none.
- **UNVERIFIED** FinTS. No primary source says either way. A third party
  (Outbank) says Trade Republic does not offer "HBCI+/FinTS PIN/TAN" and that it
  reads the website with the user's own login
  ([Outbank help](https://help.outbankapp.com/en/kb/articles/trade-republic-abfrage-in-outbank)).
  bunq is Dutch, so FinTS does not apply.
- **UNVERIFIED** An official retail API for Trade Republic. None was found, but
  absence is not proof.

## 5. bunq specifics

- **VERIFIED** No read-only API key. "Be aware that a production API key can be
  used to control your bank account and make payments on your behalf"
  ([API keys](https://doc.bunq.com/basics/authentication/api-keys)). API keys
  "grant broad permissions"
  ([authentication](https://doc.bunq.com/basics/authentication)). In bunq's
  OpenAPI spec the `UserApiKey` schema has no permission field and
  `DeviceServer` carries only `permitted_ips`
  ([spec](https://raw.githubusercontent.com/bunq/doc/develop/swagger.json)).
  Khipu's "Read-only usage — this app never creates payments" is its own
  promise, not bunq's enforcement.
- **VERIFIED** OAuth's default scope is not read-only. The developer docs list
  "Create Payments within a user's accounts", "Create Draft-Payments" and card
  management ([OAuth](https://doc.bunq.com/basics/authentication/oauth)). The
  user-facing help adds "Make payments between monetary accounts ... (without
  need for the user to approve them)"
  ([help](https://help.bunq.com/en/articles/what-s-oauth-and-how-does-it-work)).
  The two pages disagree on details, and neither is read-only.
- **VERIFIED** The read-only role is the PSD2 AISP. "PSD2-licensed developers have
  scope limitations based on their regulatory role." Integration is "entirely
  through API calls" with an eIDAS certificate and a QSeal
  ([TPP start](https://doc.bunq.com/psd2/are-you-a-third-party-provider-tpp-start-here),
  [register](https://doc.bunq.com/psd2/are-you-a-third-party-provider-tpp-start-here/register-as-a-tpp)).
- **VERIFIED** bunq Developers "is available for our bunq Pro and bunq Elite
  users" ([help](https://help.bunq.com/en/articles/bunq-developer-create-and-share-your-apps)).
- **UNVERIFIED** Whether the PSD2 route is also plan-gated.

## 6. Data shape from Enable Banking

Source: [API reference](https://enablebanking.com/docs/api/reference/) and FAQ.

- **VERIFIED** Guaranteed on a transaction: `transaction_amount` (`currency`,
  decimal `amount` as a string), `credit_debit_indicator` (`CRDT` or `DBIT`) and
  `status` (`BOOK`, `PDNG`, `CNCL`, `HOLD`, `OTHR`, `RJCT`, `SCHD`).
- **VERIFIED** Optional, so any of them may be absent: `entry_reference`,
  `booking_date`, `value_date`, `transaction_date`, `creditor` and `debtor`
  (name and account), `remittance_information` (list of strings),
  `reference_number`, `merchant_category_code`, `bank_transaction_code`,
  `balance_after_transaction`, `exchange_rate`, `note` and `transaction_id`.
- **UNVERIFIED** Whether `amount` is signed. The direction is carried by the
  indicator, and the spec is silent on the sign. This is Khipu's
  sign-double-negation trap, so check the raw payload before applying one.
- **VERIFIED** Identity: `entry_reference` is "unique and immutable for accounts
  with the same identification hashes" and usable "across different sessions",
  but "not globally unique". Some banks give none or duplicates. It is "usually"
  set only for booked rows, and pending rows "should be excluded when matching".
  Enable Banking may synthesise one "on the fly". `transaction_id` "may change
  if the list of transactions is retrieved again" and may be null, so it is not
  an identity.
- **VERIFIED** Paging: `continuation_key`, valid only in the current session. An
  empty page can still carry a key, and the page size varies by bank. Filters:
  `date_from`, `date_to`, `transaction_status`, `strategy`.
- **VERIFIED** Balances: `balance_type` is one of `CLAV CLBD FWAV INFO ITAV ITBD
  OPAV OPBD OTHR PRCD VALU XPCD`, with `last_committed_transaction`. Each bank
  supports few, "most common ... CLBD, ITAV and XPCD". There is no historic
  balance by date. Currency `XXX` can mean multi-currency or unknown.
- **VERIFIED** Account: `cash_account_type` is `CACC`, `CARD`, `CASH`, `LOAN`,
  `OTHR` or `SVGS`, with `usage` `PRIV` or `ORGA`.
- **UNVERIFIED** What bunq and Trade Republic actually populate (§8).

## 7. What this maps onto in Khipu (implications and questions, not a design)

- **The port has no consent flow.** `SourceAdapter` has `credentialFields`,
  `test` and `fetch` (`src/lib/sources/types.ts:242`): credentials are strings
  the user pastes. Nothing starts an authorisation, receives a callback
  carrying `state`, or exchanges a `code`.
- **Connection state cannot say "expires on".** `CONNECTION_STATES` is
  `configured | connected | error` (`src/services/sources.ts:66`). `considerSync`
  never picks a connection that is not `connected`, and "a failure is loud once
  rather than repeated". A lapsed consent would be one error and then silence.
  Which state shows "reconnect by date X" is open. Revocation outside Khipu is
  also possible (§1.7).
- **Fetch cannot hold session state.** The sessions, expiry dates and account
  `uid`s are produced by the system, not typed. Whether they belong in
  `connections.secret` or beside it is open. `RawAccount.externalId` must not be
  `uid` (it changes every consent). Candidates are the IBAN or
  `identification_hash`.
- **Idempotency.** The importer upserts on `(account_id, external_id)`.
  `entry_reference` is account-scoped and immutable per hash, so it fits the pair.
  It is absent at some banks and mostly on booked rows, and AGENTS.md forbids
  synthesising an id from a row index. `RawTransaction` has no pending flag, so
  pending rows would have to be dropped. All three dates are optional, so which
  becomes `RawTransaction.date` is open (bunq's adapter uses `created` today,
  `bunq.ts:81`).
- **Continuity with existing history.** The bunq adapter keys on bunq's own
  `payment.id` (`bunq.ts:79`), and the TR CSV on its `transaction_id`. If Enable
  Banking's `entry_reference` differs, switching source re-imports history under
  new ids.
- **Duplicate-account risk is concrete.** An account is unique on
  `(userId, source_key)` with `source_key = <sourceId>-<externalId>`
  (`src/lib/sources/importer.ts`). A search of `src/` found no IBAN-based merge
  across sources. A new source id for the same real bunq or TR account is a
  second row. The importer also writes `institution: sourceId`, "the rollup
  matches it against a period's coversSources" (importer comment), so rows under
  a new id would not match a reconstructed month that already covers `bunq`,
  and would count on top.
- **Background limit versus the page-load trigger.** `SYNC_CADENCE_HOURS = 6`
  (`src/lib/sources/freshness.ts:48`, "four opportunities a day") through
  `/internal/sources/refresh`, whose Actor is SYSTEM ("nobody pressed anything").
  In Enable Banking's terms that is a background fetch, so it sits exactly at the
  4-a-day ceiling per source, leaving no headroom for retries or a manual sync.
  Whether the 4 counts per account, per consent or per call is open. A
  person-triggered sync may send `Psu-*` headers and is outside the cap, but
  whether a page-load poll counts as "actively requesting" is a legal reading
  I cannot settle.
- **History is front-loaded.** The full-history window lasts about an hour after
  consent, and later pulls may be limited to 90 days. Khipu's backfill is a
  button (`SYNC_RANGES`, `BackfillCost`), so a deep pull would have to run inside
  the consent step.
- **Key storage.** Credentials are one AES-256-GCM JSON blob per
  `(userId, sourceId)` (`src/db/schema.ts`, `src/lib/crypto.ts`), with the key
  beside the database, which defends against a stray copy and not against
  someone with the home directory (AGENTS.md § Data safety). The RSA key signs
  for every session of the app (§1.4), so its loss is wider than one bank API
  key.
- **Multi-tenancy.** Every table is `userId`-scoped, but Enable Banking's terms
  tie a restricted app to one Control Panel user and bar reading others'
  accounts. Each Khipu user needs their own application, key and whitelist, and a
  shared app would return empty lists to other users (FAQ). Khipu cannot ship a
  common Enable Banking application.
- **"Manage connections inside Khipu" is half possible.** Connect, reconnect,
  status and disconnect map to `POST /auth` plus `POST /sessions`, `GET` and
  `DELETE /sessions/{id}`. Whitelisting an account is a Control Panel action with
  no API found, so a new bunq sub-account needs a manual step.
- **Trade Republic, if connected, is a degraded second source.** Without
  descriptions the adapter's `TYPE` classification and description rules cannot
  run, and trades, dividends, interest and tax would be indistinguishable
  amounts. The one thing PSD2 adds is a bank-reported cash balance (which balance
  types Trade Republic returns is untested) against the derived one that
  `balances: "derives"` produces, which AGENTS.md already asks to be checked
  against "the broker's own figure".

## 8. Open questions only a hands-on spike can answer

Link a reader's bunq and Trade Republic in restricted mode, then inspect the
raw responses.

1. **bunq:** which accounts the consent offers (main, savings, joint,
   sub-accounts), and whether each needs its own whitelisting.
2. **bunq:** is `entry_reference` present, and does it equal the `payment.id`
   Khipu stores today? Are description and counterparty (name and IBAN)
   populated? Is `amount` signed? Which dates appear? Are pending rows present?
   The counterparty IBAN decides how bunq's internal transfers are recognised
   after the switch (ADR-0016).
3. **Trade Republic:** does `/accounts` list the depot? Which fields come back?
   Do savings-plan buys, dividends, interest and tax appear, and how are they
   signed? Does `entry_reference` equal the CSV `transaction_id`?
4. Real history depth at first authorisation and after an hour, per bank.
5. ~~Real enforcement of the 4-a-day cap.~~ No longer needed: under ADR-0017
   every sync is started by the reader and sends `Psu-*` headers.
6. Whether a new session expires the old one at either bank, and what the annual
   KYC expiry looks like.
7. Whether `identification_hash` is identical across a re-authorisation, and
   whether the whitelist survives it.
8. Redirect rules: https only? Would `localhost`, `https://127.0.0.1:<port>` or
   Khipu's real hostname be accepted? Does the callback need an existing Khipu
   login?
9. Balance types returned, and `balance_after_transaction` availability.
10. Whether bunq's PSD2 route works on a reader's current plan, and the limit on
    linked accounts.
11. Whether Enable Banking's ISO certificate is renewed after 2026-11-02.
12. Whether an `entry_reference` that Enable Banking synthesises is the same on
    two fetches of the same rows. ADR-0015's id rule depends on it.

## 9. Going commercial: would Enable Banking still be the one?

Researched 2026-10-15, by the same method and convention, to answer: if Khipu is
sold as a subscription to people in Germany and the Netherlands, is Enable
Banking still the right Aggregator? Only the vendors' public pages were read; a
quote was asked of nobody.

**No Aggregator sells broader terms to an individual.** Every commercial route
is a signed agreement plus a company check (KYB) on a legal entity. Only finAPI
publishes prices.

| Aggregator | Can an unlicensed company use it? | Published price | Coverage and stability |
|---|---|---|---|
| Enable Banking, paid | **VERIFIED** yes, under its FIN-FSA licence, after a contract and KYB ([knowledge base](https://enablebanking.com/knowledge-base), [FAQ](https://enablebanking.com/docs/faq/)) | Per connected account per month, plus a monthly minimum; **UNVERIFIED** amounts | **VERIFIED** bunq, ING, N26, Revolut and Wise in DE and NL, and 354 DE Sparkassen, non-beta at 180 days ([list](https://enablebanking.com/api/aspsps)). Vendor says profitable since end-2025 on EUR 1m total funding ([blog](https://enablebanking.com/blog/2026/09/01/enable-banking-named-45-on-the-sifted-100-nordics-2026)) |
| finAPI | **VERIFIED** yes, with its PSD2 licence as a paid add-on and its Web Form mandatory ([docs](https://documentation.finapi.io/access/licensed-vs-unlicensed)) | **VERIFIED** ([prices](https://www.finapi.io/en/prices/)): about EUR 260 a month up to 200 users and EUR 1,300 at 1,000 (Germany, B2C, net of VAT); NL is an extra add-on | DE and NL at country level only; the bank list is on request. Fabrick bought 75% in June 2025 ([about](https://www.finapi.io/en/about-finapi/about-us/)) |
| BANKSapi | **VERIFIED** BaFin-licensed, licence included ("REG/Protect", [page](https://banksapi.de/en/reg-protect-en/)) | Per user per month, no amounts; 32-day free trial ([page](https://banksapi.de/en/open-banking-en/)) | Germany, Austria and Switzerland only, so no NL |
| Tink | **VERIFIED** yes, on Tink's licence, after onboarding and KYB; no full white-label ([legal FAQ](https://www.tink.com/legal/faq/)) | Standard is "contact us"; **background refresh is Enterprise only** ([pricing](https://tink.com/pricing)) | **UNVERIFIED** (behind its console) |
| TrueLayer | **VERIFIED** on its licence, with its flow | None found | **VERIFIED** its current Data API v3 is UK-only ([docs](https://docs.truelayer.com/docs/enable-your-users-to-connect-their-bank-account.md)) |
| Yapily | **VERIFIED** "Yapily Connect" on its licence; the bank screen names Yapily ([docs](https://docs.yapily.com/tools-and-services/yapily-connect/overview.md)) | "Let's talk" ([pricing](https://www.yapily.com/pricing)) | Public list has bunq, N26 and Sparkassen; ING, Revolut, Wise and Trade Republic are not listed |
| Salt Edge, Powens | Partner or agent programmes via sales ([Salt Edge](https://docs.saltedge.com/partners/v1/), [Powens](https://docs.powens.com/documentation/integration-guides/advanced/custom-connection-implementation.md)) | None published | **UNVERIFIED** EU licensing not stated |
| Plaid EU | Custom plans only ([billing](https://plaid.com/docs/account/billing/)) | Custom | Not a fit |
| GoCardless | Signups still closed ([page](https://bankaccountdata.gocardless.com/new-signups-disabled)) | — | — |

**The licence question, VERIFIED as text and UNVERIFIED as advice.** BaFin's
guidance on the ZAG ([Merkblatt, July 2024](https://www.bafin.de/SharedDocs/Veroeffentlichungen/DE/Merkblatt/mb_111222_zag.html))
says a party does not itself provide an account-information service if all of
these hold:

- it does not itself promise the service;
- it never receives the bank credentials;
- it receives the data from a licensed or registered provider;
- the account holder has their own contract with that provider.

The same text excludes software that runs only on the user's own devices,
because that is not an online service. A hosted subscription is one, so it
cannot rely on that exclusion. Dutch treatment was not checked. The first
condition turns on how Khipu words "connect your bank", which is a question for
counsel.

**What changes moving from restricted mode to a paid agreement with Enable
Banking:**

- A written agreement replaces the free Terms, KYB runs on the company, and
  Enable Banking reviews and keeps monitoring the app's terms, privacy page and
  data-protection mailbox (**VERIFIED**, FAQ).
- One application serves every user, with no whitelisting. This is ADR-0016's
  fallback for Members who have set no application of their own.
- Users accept Enable Banking's Terms and Privacy Notice before the bank
  redirect, on its page or in an embedded widget (**VERIFIED**). The vendor is
  "completely invisible" only to a customer with its own licence.
- Re-authorising an account already connected is not charged again
  (**VERIFIED**). The liability cap and SLA are **UNVERIFIED**; the free Terms
  cap liability at EUR 100.
- Unchanged: 180-day re-consent (90 at Trade Republic), history limits, and
  Trade Republic's thin feed, which is the bank's and affects every Aggregator.

**What only a quote or a call can settle:**

1. Enable Banking's per-account price, minimum, term, liability cap and SLA, and
   whether a young one-person company passes KYB.
2. Written confirmation, plus counsel's view, that Khipu is not itself an
   account-information provider under the ZAG and the Dutch Wft.
3. Bank-by-bank coverage in writing, with beta status.
4. Cost per user at about three accounts each: finAPI's published figures
   against Enable Banking's per-account quote and BANKSapi's per-user one.
