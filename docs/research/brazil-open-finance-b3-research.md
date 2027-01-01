# Brazil: bank accounts through Open Finance Brasil, investments through B3 — primary-source research

What this is: a fact-finding pass on whether Khipu can get, for Brazil, what
Enable Banking gives it in Europe (ADR-0016) — a read-only Aggregator a private
individual can sign up for — and, beyond that, investments: positions, trade
history, proventos and fixed income from B3 and from Brazilian brokers. It lays
out the options, what each costs, and how each would sit in Khipu. It does not
design the feature and takes no decision; the decisions belong in an ADR.

Researched 2026-12-13. Every page was fetched that day unless a date is given.
PDFs were downloaded and read in full with `pdftotext`; OpenAPI specs were read
from the YAML in the Open Finance Brasil GitHub repository, not from a rendered
portal.

Confidence convention, as in `crypto-integration-research.md`:

- **VERIFIED**: a primary source (the regulator's text, the vendor's own docs,
  terms or pricing page, a machine-readable spec) states it directly.
- **UNCLEAR**: the primary source is silent or ambiguous. The absence is the
  finding, and nothing has been guessed to fill it.
- **SECONDARY**: found only in news, blogs, forums or third-party guides. Called
  out every time.

---

## Summary: the findings that change scope

1. **There is a free, sanctioned path for a private individual, and it is
   Pluggy's "Meu Pluggy".** Pluggy's own docs: "If you are an individual who wants
   to read **your own** bank accounts with code … the path is **Meu Pluggy** plus
   the **MeuPluggy connector**. It is free, needs no due diligence and does not
   expire with the trial. It is for personal use only (up to 5 connections, no
   commercial use)." Through it, Open Finance data reaches your own Pluggy
   application: accounts, transactions, credit cards and, per Meu Pluggy's own
   guide, investments. This refutes the claim in `nubank.ts` that there is "no
   path for an individual" (§ 9).
2. **Pluggy is a registered Open Finance data participant.** The Open Finance
   Brasil participants directory lists "PLUGGY BRASIL INSTITUICAO DE PAGAMENTO
   LTDA" (CNPJ 37.943.755/0001-30) with an Active `DADOS` role. So are Belvo,
   Celcoin, Iniciador and Klavi. The data is regulated only where the
   institution supports Open Finance. Meu Pluggy's README says "*Most* of the
   financial institution support the official Open Finance connectivity", and
   Pluggy's Terms also describe reading with "dados credenciais informados pelo
   Usuário" (credentials the user supplies). Which connector Meu Pluggy uses for
   each bank is UNCLEAR.
3. **Meu Pluggy fits ADR-0016's "each user brings their own application"
   naturally.** Each Khipu user signs up for their own Pluggy Dashboard and their
   own Meu Pluggy account. That is exactly the shape the free tier allows. The
   fit is not perfect, in four places (§ 7):
   - consent happens outside Khipu;
   - Pluggy syncs every 24 h on its own schedule and the items "cannot be updated
     manually", which collides with ADR-0017;
   - the authorisation expires after one year;
   - the `itemId` may change on renewal.
4. **Open Finance Brasil's investment APIs carry positions AND trades, but only
   12 months of trades.** The regulated specs exist for variable income, bank
   fixed income, credit fixed income, Treasury titles and funds. Every
   `/transactions` endpoint is documented as "últimos 12 meses". So holdings can
   be `"reports"`, but a cost basis or a return that reaches past twelve months
   cannot be defended from this feed alone. The split/desdobramento event has no
   enum value.
5. **B3's investor API (successor of CEI) is real, official and business-only in
   practice.** It is licensed to companies under a contract, after a security
   self-assessment. From January 2027 it costs a **R$ 500/month floor** for
   variable income plus Tesouro Direto, and **R$ 4,000/month plus R$ 0.35 per
   connection** for the fixed-income add-on (Ofício Circular 073/2026-VPC). No
   source says a pessoa física may or may not contract it: UNCLEAR. Kinvo, Gorila,
   Investidor10, Status Invest and myProfit appear on B3's own page of companies
   using the integration. The page does not say that each of them consumes the
   API specifically. The path it describes is a commercial licence.
6. **The 12-month consent cap is gone.** Resolução Conjunta nº 7/2023 rewrote
   art. 10 § 1º III to "prazo de validade compatível com as finalidades". The
   consents spec allows a consent "com prazo indeterminado", and Pluggy requests
   non-expiring consents by default. The one-year limit that remains on the Meu
   Pluggy path is Pluggy's own authorisation layer, not the regulation's.
7. **The B3 Área do Investidor's own Excel/PDF export remains the honest
   long-history fallback.** B3's data starts on 01/11/2019, while Open Finance
   Brasil keeps 12 months of trades. B3 describes desdobramento and grupamento
   in the *API's* Movimentação. That the *Excel export* carries them too is
   inferred from that, and must be confirmed with samples (Q7).

---

## 1. The regulatory frame (Open Finance Brasil)

### 1.1 Who may consume Open Finance data directly — VERIFIED

Resolução Conjunta nº 1/2020, consolidated text v10, includes amendments up to
Resolução Conjunta nº 21 of 22/10/2026
(https://normativos.bcb.gov.br/Lists/Normativos/Attachments/51028/Res_Conj_0001_v10_L.pdf):

- Art. 1º: the resolution covers "instituições financeiras, instituições de
  pagamento e demais instituições autorizadas a funcionar pelo Banco Central do
  Brasil".
  - Translation: "financial institutions, payment institutions and other
    institutions authorised to operate by the Central Bank of Brazil".
- Art. 2º IV: an "instituição receptora de dados" is an "instituição
  participante". Art. 6º lists the participants, and they are all such
  institutions.

**So direct participation needs a BCB-authorised institution.** That is what
`nubank.ts` says, and it is correct. An individual cannot be a receptora.

### 1.2 Partnership model (new in October 2026) — VERIFIED

Resolução Conjunta nº 21/2026 adds two definitions to art. 2º:

- **XVI "instituição integradora"**: "instituição receptora de dados que celebra
  contrato de parceria para a transmissão de dados oriundos do Open Finance para
  uma entidade parceira".
  - Translation: a data-receiving institution that signs a partnership contract
    to pass Open Finance data on to a partner entity.
- **XVII "entidade parceira"**: "entidade que celebra contrato de parceria com
  instituição integradora para a recepção de dados".
  - Translation: an entity that signs a partnership contract with an integrating
    institution in order to receive the data.

Art. 36 § 8º–9º says what the integrating institution must do before it shares:

- it must "obter o consentimento do cliente de forma expressa e relativamente a
  cada entidade parceira" (obtain the customer's express consent for each partner
  entity);
- that consent must be given "no ambiente da instituição integradora" (in the
  integrating institution's own environment).

Art. 36 § 11 exempts sharing with an entity that acts "exclusivamente como
operador" (purely as a processor) in the LGPD's sense (Lei 13.709 art. 5º VII).

**How this applies to Khipu is UNCLEAR, and no primary source addresses it.**
Meu Pluggy's flow, where the user authorises an application inside Meu Pluggy,
is shaped like art. 36 § 9º's "consent in the integradora's environment". Two
questions are open:

- whether Pluggy treats a personal-use application as an *entidade parceira*;
- whether a person reading their own data is outside art. 36 altogether.

Neither Pluggy's docs nor the resolution says. It is relevant only if Khipu is
ever run as a service for others (open question Q6).

### 1.3 History and consent duration — VERIFIED

- **Minimum history.** Art. 5º § 5º II says sharing "abrange, no mínimo, os dados e
  o histórico de transações realizadas nos últimos doze meses". In translation:
  it covers, at a minimum, the data and the transaction history of the last
  twelve months. This is a floor that holds for the life of a consent. It is not
  Europe's "about an hour after consent" window.
- **Consent duration.** Art. 10 § 1º III now reads "ter prazo de validade
  compatível com as finalidades" (a validity period compatible with the purposes),
  as rewritten by Resolução Conjunta nº 7 of 26/10/2023. The 12-month cap of the
  original 2020 text is gone.
  - The consents API v3.3.1 field `expirationDateTime` says: "Em casos de
    consentimento com prazo indeterminado o campo não deve ser enviado." In
    translation: for a consent with no end date, the field must not be sent.
    Source: https://raw.githubusercontent.com/OpenBanking-Brasil/openapi/main/swagger-apis/consents/3.3.1.yml
  - A BCB vote (Voto do BC 94/2024) describes the change. Mobile Time
    (SECONDARY, 26/10/2023) reports that it applies to pessoa física.
- **Account transactions.**
  - `/accounts/{id}/transactions` (accounts v2.4.2): "É permitida uma consulta
    máxima que se estenda em 12 meses no passado mais 12 meses no futuro." In
    translation: a query may reach at most 12 months back and 12 months forward.
  - `transactions-current` covers 7 days.
  - Each transaction carries `transactionId`, `transactionName` (the
    description), `creditDebitType`, `type`, an amount object with `currency`,
    and the counterparty: `partieCnpjCpf`, `partieCompeCode`, `partieBranchCode`,
    `partieNumber`.
  - On ids, the spec says: "O ideal é que o `transactionId` seja imutável" (ideally
    the `transactionId` is immutable), subject to a per-type immutability table.
    So it is **not guaranteed stable**.

### 1.4 Certificates — partly SECONDARY

Open Finance Brasil's "Padrão de Certificados 2.1" requires ICP-Brasil certificates
for communication between participants
(https://openfinancebrasil.atlassian.net/wiki/spaces/OF/pages/246054913, a
JS-rendered Confluence page, seen only as a search snippet).

The detail that the certificate subject carries the participant's CNPJ and its
directory code comes from a Sensedia guide
(https://docs.sensedia.com/en/open-finance-guide/Latest/certificados.html). That
makes it **SECONDARY**.

The `nubank.ts` claim of "ICP-Brasil certificates issued against a CNPJ" is
consistent with both sources. It is moot for an individual, who cannot be a
participant anyway (§ 1.1).

---

## 2. Open Finance Brasil Phase 4: the investment APIs (the regulated data shape)

Read from `github.com/OpenBanking-Brasil/openapi`, folder `swagger-apis/`:

| Product | Spec (latest stable) | Endpoints |
|---|---|---|
| Renda Variável | `variable-incomes/1.3.0.yml` | `/investments`, `/{id}`, `/{id}/balances`, `/{id}/transactions` (12 m), `/{id}/transactions-current` (7 d), `/broker-notes/{brokerNoteId}` |
| Renda Fixa Bancária (CDB, RDB, LCI, LCA) | `bank-fixed-incomes/1.1.0.yml` | same five, 12 m history |
| Renda Fixa Crédito (debêntures, CRI, CRA) | `credit-fixed-incomes/1.1.0.yml` | same five, 12 m history |
| Títulos do Tesouro Direto | `treasure-titles/1.1.0.yml` | same five, "(últimos 12 meses)" |
| Fundos de Investimento | `funds/1.1.0.yml` | same five, 12 m history |

**VERIFIED** facts from the specs:

### 2.1 Variable income

- **Granularity.** "A granularidade de exposição de operações de renda variável se
  dá por cada ativo (ticker)." In translation: variable income is exposed one
  asset (ticker) at a time. Identification is `issuerInstitutionCnpjNumber`,
  `isinCode` and `ticker`.
- **Positions (`/balances`).** The fields are `referenceDate`, `quantity`,
  `closingPrice` {amount, currency}, `grossAmount`, `blockedBalance` and
  `priceFactor`.
  - **There is no acquisition price or average cost on the position.**
- **Trades (`/transactions`).** The fields are `transactionId`, `type`
  (`ENTRADA`|`SAIDA`), `transactionType`, `transactionDate` ("Data do pregão",
  the trading-session date), `transactionQuantity`, `transactionUnitPrice`,
  `transactionValue`, `priceFactor` and `brokerNoteId`.
  - **`transactionType` enum**: `COMPRA, VENDA, DIVIDENDOS, JCP, ALUGUEIS,
    TRANSFERENCIA_CUSTODIA, TRANSFERENCIA_TITULARIDADE, OUTROS`. There is **no
    value for desdobramento, grupamento or bonificação**, so a split can only
    arrive as `OUTROS` or not at all.
  - **Quantity is unsigned**: pattern `^\d{1,15}\.\d{2,8}$`. Direction comes from
    `transactionType`.
  - **The `type` trap.** "Nos casos de pagamento de dividendos, JCP e aluguéis,
    fica convencionado que será considerado que o tipo de movimento será saída."
    In translation: by convention, dividend, JCP and rental payments are recorded
    as SAIDA (outflow). Signing cash by `type` would turn every dividend into an
    outflow. Sign it from `transactionType`.
  - **`priceFactor`**: "Fator que indica o número de ações utilizadas para a
    formação do preço" (the number of shares the price is quoted for). A price
    quoted per lot of 1,000 read as a per-share price is the same class of error
    as GBp pence (AGENTS.md § Market data).
- **Broker note (`/broker-notes/{id}`).** The fields are `brokerNoteNumber`,
  `grossValue`, `brokerageFee`, `clearingSettlementFee`,
  `clearingRegistrationFee`, `stockExchangeAssetTradeNoticeFee`,
  `stockExchangeFee`, `clearingCustodyFee`, `taxes`, `incomeTax` and `netValue`.
  These are fees per note, not per trade.

### 2.2 Fixed income and Treasury

The `Remuneration` object gives:

- `preFixedRate`;
- `postFixedIndexerPercentage`;
- `indexer`, plus `indexerAdditionalInfo`;
- `rateType`, `ratePeriodicity`, `calculation`.

That is the indexer, the rate and the "110% do CDI" shape the reader needs.

### 2.3 Funds

- **Identification**: `cnpjNumber`, `isinCode`, ANBIMA category, class and
  subclass.
- **Balance**: `quotaQuantity`, `quotaGrossPriceValue`, `grossAmount`,
  `netAmount`, `incomeTaxProvision`, `financialTransactionTaxProvision`.
- **Transactions**: quota price and quantity, plus `incomeTax`,
  `financialTransactionTax` and `transactionExitFee`.

### 2.4 Currency

Every amount is `{amount, currency}`, so currency travels with the price.

### 2.5 Mandatory dates per product — UNCLEAR

No primary page was reached that gives the current mandatory date for each
product.

News (SECONDARY) dates the start of investment-data sharing ("Open Investment") to
29 September 2023:

- InfoMoney, https://www.infomoney.com.br/minhas-financas/open-investments-nova-etapa-do-open-finance-agora-abarca-os-investidores-veja-o-que-muda-na-pratica/
- Agência Brasil, 2021-12, on the original phase-4 timetable.

That the five specs are at stable 1.x versions in the repository is VERIFIED.

---

## 3. Option A1: Pluggy, via Meu Pluggy (personal use)

### 3.1 Access for a private individual — VERIFIED

- **The docs.** https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use.md
  states the quotation in Summary 1: "free, needs no due diligence and does not
  expire with the trial … personal use only (up to 5 connections, no commercial
  use)." Companies are directed to Sales instead.
- **The pricing page.** https://www.pluggy.ai/precos lists the MeuPluggy connector
  as free, "limitado a 5 conexões ativas por titular" (limited to 5 active
  connections per account holder). The paid "Dados" plan starts at **R$ 2.500/mês**
  for "até 500 conexões ativas" (up to 500 active connections). A 15-day trial
  needs no card.
- **The contact page.** https://docs.pluggy.ai/en/docs/get-started/contact.md says
  free applications "can only create items on the Sandbox (Pluggy Bank) and
  MeuPluggy connectors". Any other connector returns
  `400 CLIENT_PLAN_REAL_CONNECTORS_NOT_ALLOWED`. Data intelligence
  (categorisation, enrichment) is paid only.
- **Meu Pluggy's own guide.** https://meu.pluggy.ai/api-guide says "É gratuito"
  (it is free). It also says: "Cada conexão cria um Item com acesso a saldos,
  transações, investimentos e dados de identidade." In translation: each
  connection creates an Item with access to balances, transactions, investments
  and identity data.
  - The sources disagree here. Meu Pluggy's GitHub README lists "checking
    account, savings account, credit cards, transactions, loans", which omits
    investments. Pluggy's docs say `expenses` on investment transactions is
    returned "from Meu Pluggy connections", which implies investments flow.
    Confirm it on a real account (Q1).
- **The 5-connection cap** is per bank authorised in Meu Pluggy, not per account:
  "once per connected bank in MeuPluggy (bank, not bank account)"
  (https://github.com/pluggyai/meu-pluggy). For one person that is roughly five
  institutions. Whether Pluggy counts a bank's personal connector and its
  investment-broker connector separately (for example BTG 675 vs 614) is UNCLEAR.
- **No CNPJ is required.** Neither the pricing page nor the guide asks for one.
  Pluggy's general Terms (https://www.pluggy.ai/docs/termos-e-condicoes-de-uso.pdf)
  require only that the user "ter o poder de celebrar um contrato vinculativo" (be
  able to enter a binding contract) and be resident "de um país onde o Serviço
  está disponível" (in a country where the service is available). The Terms do
  not mention Meu Pluggy. No separate Meu Pluggy terms page was found; the api
  guide links only a privacy notice. Whether a Brazilian resident abroad who
  holds Brazilian accounts qualifies is **UNCLEAR**.

### 3.2 Regulatory standing

The participants directory
(`https://data.directory.openbankingbrasil.org.br/participants`, the public JSON)
lists Pluggy with role `DADOS`, status `Active`. That this role is the
data-receiver role is the directory's naming convention: VERIFIED that the role is
present, SECONDARY for what the label means.

The Terms still say Pluggy accesses institutions "diretamente ou por meio de
parceiros regulados pelo Banco Central do Brasil" (directly or through
BCB-regulated partners).

### 3.3 Flow

From the personal-use guide, VERIFIED:

1. Connect each bank at meu.pluggy.ai, which runs the regulated consent: CPF,
   then the bank's app.
2. In the Pluggy Dashboard, open the application's "Demo" page, choose the
   **MeuPluggy** connector, and sign in with the Meu Pluggy account.
3. Copy the `itemId` from the Dashboard. "`GET /v2/items` is not available for
   Meu Pluggy accounts."
4. Call `POST /auth` with `clientId`/`clientSecret` to get an API key, then call
   `GET /accounts?itemId=`, `GET /transactions?accountId=` and so on.

Whether a user's own application can open the Pluggy Connect widget with the
MeuPluggy connector **from inside Khipu** is **UNCLEAR**. The guide shows only the
Dashboard Demo page. The Connect Token docs
(https://docs.pluggy.ai/en/docs/connect-widget/authentication.md) describe a
generic `POST /connect_token` for 30 minutes and do not mention Meu Pluggy.

### 3.4 Expiry and refresh — VERIFIED

- **The authorisation lasts one year.** "it **lasts one year** from the moment you
  grant it". It is exposed as `consentExpiresAt`.
- **On lapse:** `status: LOGIN_ERROR`, with `error.code` set to
  `USER_AUTHORIZATION_EXPIRED`, and reads come back empty.
- **Renewal:** repeat step 2. "An update triggered by the API or by the automatic
  sync cannot renew it."
- **The id may change:** "Do not assume the same itemId … reconcile them by their
  own ids."
- **Refresh:** "Meu Pluggy refreshes every 24 hours". Items "cannot be updated
  manually".
- **The bank-side consent** has no expiry by default
  (https://docs.pluggy.ai/en/docs/connections/consents.md): "By default, Open
  Finance Consents have no expiration." That is Pluggy's general default for
  items an application creates. Meu Pluggy creates these consents itself, and
  no source states its own setting.

### 3.5 History depth — VERIFIED

The Open Finance rate limits are on
https://docs.pluggy.ai/en/docs/open-finance/rate-limits.md:

- non-recent transactions are fetched as "7 to 365 days ago" at item creation and
  then every 7 days;
- investment transactions are fetched as "History – 7 to 365 days ago".

So the first pull covers about 12 months.

https://docs.pluggy.ai/en/docs/open-finance/considerations-faq.md adds three
points:

- "only active investments at the moment of the first connection are returned";
- XP's regulated connector gives 1 year of investment transactions on the initial
  update;
- credit card "open bills are not returned until the bills are closed or overdue".

### 3.6 Data shape and the Khipu traps — VERIFIED

Sources: `products/investments.md`, `products/investment-transactions.md` and
`connections/open-finance-vs-direct-fields.md`, all under
`https://docs.pluggy.ai/en/docs/`.

**Investment (position):**

- Fields: `name`, `code`, `isin`, `type`/`subtype` (for example EQUITY/STOCK,
  EQUITY/BDR, EQUITY/REAL_ESTATE_FUND, FIXED_INCOME/TREASURY, FIXED_INCOME/CDB,
  MUTUAL_FUND/…), `quantity`, `value`, `amount`, `balance`, `amountOriginal`,
  `currencyCode`, `dueDate`, `rate`, `rateType` (CDI|SELIC|IPCA|…),
  `fixedAnnualRate`, `issuer`, `status`.
- **`value` is "Quota's current value at `date`", a unit price. It is NOT cost.**
  This collides by name with Khipu's rule that "`value` is cost basis". The
  adapter must map Pluggy `value` to a price and `amountOriginal` ("Amount
  originally invested") to cost, by name and with a comment.
- On Open Finance connectors, `amountProfit` and the performance rates are `null`.
- `issueDate` for equities is the asset's own creation date: "There is no field
  with the user's acquisition date."
- **`currencyCode` is optional.** A position at Avenue (US equities) must not
  default to BRL (AGENTS.md: currency travels with every price).
- Nubank's "Caixinhas" arrive as CDBs.

**Investment transaction:**

- Fields: `id`, `type` (BUY, SELL, TAX, TRANSFER, INTEREST, AMORTIZATION),
  `movementType`, `quantity`, `value`, `amount`, `netAmount`, `date`,
  `tradeDate`, `brokerageNumber`, `priceFactor`, and an `expenses` breakdown.
  "`expenses` is returned for … Open Finance connections and from Meu Pluggy
  connections."
- INTEREST folds dividends, FII income, JCP and coupons into one type. There is
  **no split type**, which mirrors the regulated enum in § 2.1.

**Transactions (bank):**

- `providerId` is "The institution's own transaction id. The only stable
  provider-side identifier we expose."
- Pluggy also documents that the institution's id may change when a scheduled
  payment settles, in which case Pluggy matches by amount and date
  (considerations-faq § Scheduled payments).
- The counterparty is in `paymentData`, populated per institution.

**Idempotency key.** The evidence on the two candidates is not symmetric:

- **Pluggy's own transaction `id`.** VERIFIED stable across one kind of
  provider-id change. When a scheduled payment settles, the transaction becomes
  POSTED "as an in-place update (`transactions/updated`, same `id`)", even when
  the institution changed its own id. Whether it survives a Meu Pluggy
  *renewal* is UNCLEAR: "Do not assume the same itemId … reconcile them by their
  own ids."
- **`providerId`.** It carries the regulated `transactionId`, which is only
  "ideally immutable". It can change at settlement, as above.

Neither is stated to survive a renewal. Measure before choosing (Q3).

### 3.7 Coverage — VERIFIED (weekly table, last change 2026-12-07)

https://docs.pluggy.ai/en/docs/open-finance/institutions-coverage.md lists Open
Finance connectors with Accounts, Transactions, Credit Cards, Investments and
Inv. Transactions all available for:

- Nubank, Itaú, Bradesco, Banco do Brasil, Inter, BTG Pactual;
- XP Banking;
- Rico Investimentos, Clear Corretora;
- BTG Pactual Investimentos;
- Íon (Itaú's investment platform).

https://docs.pluggy.ai/en/docs/open-finance/investments.md shows subtypes actually
received. STOCK, BDR, REAL_ESTATE_FUND, ETF, CDB, LCI, LCA, TREASURY and fund
classes are all green for Nubank (612), XP Banking (602), Rico (605), BTG
Investimentos (614), Íon (677) and Inter (823).

Pluggy's table carries this caveat: "A 🔴 does not necessarily mean the
institution does not offer that subtype."

**Avenue** appears only as a **direct** (non-regulated) connector, with Equity and
ETF (`connections/investments-coverage.md`). Whether Meu Pluggy offers that
connector inside its own portal is **UNCLEAR**. The free plan's
`CLIENT_PLAN_REAL_CONNECTORS_NOT_ALLOWED` limit covers only items your own
application creates, and no source lists the connectors Meu Pluggy itself offers
(Q1).

### 3.8 Fit with Khipu

**It is an Aggregator implementation (ADR-0016)**, with the following mismatches:

| ADR-0016/0017 assumption | Meu Pluggy reality |
|---|---|
| Khipu starts and completes the Consent | Consent happens at meu.pluggy.ai, and the app link happens on the Pluggy Dashboard (UNCLEAR whether it can happen in-app, Q2) |
| Full history only in the consent callback | 12 months is a regulatory floor, re-fetched weekly; no callback race |
| Sync is the reader's act (ADR-0017) | Pluggy syncs every 24 h; items "cannot be updated manually"; "Sync now" can only re-read Pluggy's copy |
| `expired` state from the stored end date | Maps cleanly onto `consentExpiresAt` and `USER_AUTHORIZATION_EXPIRED` |
| List banks for a country | The bank list is Meu Pluggy's; the app sees one item per bank already connected |
| Each user brings their own application | Matches exactly: each Member has their own Dashboard app and Meu Pluggy account; 5 connections each |
| Selling Khipu as a service | Excluded by "no commercial use"; needs the paid plan (R$ 2.500/month minimum) |

Two more mapping points:

- **Holdings are `"reports"`.** The position comes with a quantity and a
  unit price.
- **Balances are `"reports"`.**

---

## 4. Option A2: other Open Finance aggregators (Belvo, Celcoin, Klavi, Iniciador, Quanto, TecBan)

| Vendor | Directory role (VERIFIED, participants JSON) | Individual access | Price |
|---|---|---|---|
| Belvo Instituição de Pagamento | `DADOS`, `PAGTO` Active | **UNCLEAR**: sandbox exists ("two environments: sandbox and production", https://developers.belvo.com/docs/api-environments); production access is by request, terms not found. 2022 launch post targets "regulated companies (S1 to S5 …)" (https://belvo.com/?p=10656) | belvo.com/pricing returned 404. A forum post (SECONDARY) cites ~R$ 6k/month |
| Celcoin IP | `CONTA`, `DADOS`, `PAGTO` Active | No personal tier found; marketed to companies (SECONDARY, Finsiders) | UNCLEAR |
| Klavi IP e Gestão de Dados | `DADOS`, `PAGTO` Active | B2B (SECONDARY, Finsiders) | UNCLEAR |
| Iniciador IP | `DADOS`, `PAGTO` Active | SaaS for institutions (SECONDARY) | UNCLEAR |
| Quanto | not found under that name in the directory JSON | B2B, bank-backed (SECONDARY) | UNCLEAR |
| TecBan | not researched beyond this table | UNCLEAR | UNCLEAR |

Belvo's API reference has "Investments Brazil" and "Investment Transactions
Brazil" schemas
(https://developers.belvo.com/apis/belvoopenapispec/investment-transactions/listinvestmenttransactionsbrazil,
seen in search). Its widget guide says some Open Finance resources are opt-in, and
that a customer should "contact your representative as additional costs apply".

**Resellers on top of Pluggy (SECONDARY).** A TabNews post (about mid-2026, by
relative date) reports "Banco MCP", which "roda Pluggy por baixo dos panos" (runs
Pluggy under the hood), from about R$ 19,90/month per connection. The post's
comments mention Meu Pluggy, Polp, and Cumbuca's "of-data-mcp". None was verified.
Each adds a second intermediary in the data path.

---

## 5. Option B: B3 Área do Investidor APIs (successor of CEI)

### 5.1 History — VERIFIED

- B3 shut down the CEI for investors on **26/11/2021**. Fintechs kept access until
  a later cut-off.
  - Source: CE 032/2022-VPC, 1 April 2022,
    https://www.b3.com.br/data/files/3A/71/1E/58/DD5EF7104532BBF7AC094EA8/CE%20032-2022-VPC%20APIs%20%C3%81rea%20Logada%20B3.pdf
- The same communiqué declared the Área do Investidor APIs in production from
  that date.
- Ofício Circular 073/2026-VPC repeats this: "As APIs da Área do Investidor da B3
  foram lançadas em abril de 2022" (were launched in April 2022).

### 5.2 Who may use it — VERIFIED that it is contract-based; UNCLEAR for a pessoa física

CE 032/2022 addresses the APIs to "bancos, corretoras, fintechs e demais
empresas interessadas (mediante consentimento do investidor e aprovação da
infraestrutura técnica e reputacional pela B3)". In translation: banks,
brokers, fintechs and other interested companies, subject to investor consent
and B3's approval of their technical and reputational infrastructure.

B3's webinar deck
(https://www.b3.com.br/data/files/99/00/1E/5D/6C39F71026F0F8F7AC094EA8/Material%20Webinar.pdf)
describes contracting as two steps:

1. A "Self Assessment": a 19-question information-security and data-protection
   questionnaire, plus a cyber-security score built from public information.
2. A "Contrato" (contract).

The integrations page
(https://b3.com.br/pt_br/produtos-e-servicos/central-depositaria/canal-com-investidores/integracoes-da-area-do-investidor-apis/)
says data goes to "fintechs e instituições financeiras e não financeiras que
contratarem referida API". Contracting is through contratacao@b3.com.br or
+55 11 2565-5080.

**No B3 source says whether an individual may contract.** Nothing says "CNPJ
only", and nothing offers a personal tier. Under the price floor in § 5.3, the
question is academic for one person.

### 5.3 Price — VERIFIED

Ofício Circular 073/2026-VPC, 12 November 2026:
https://www.b3.com.br/data/files/8A/B4/69/B1/011D1A108E6A2C1AAC094EA8/OC%20073-2026-VPC%20NOVA%20POLITICA%20COMERCIAL%20DAS%20APIS%20DA%20%C3%81REA%20DO%20INVESTIDOR_PT.pdf

**What changes, from January 2027:**

- One policy "de cobrança por conexões autorizadas por mês" (charging per
  authorised connection per month) replaces the two earlier models, "consolidação
  de carteira" and "distribuição de dados/profissional especializado".
- **It also replaces** the earlier per-CPF tiers:
  - Ofício Circular 177/2024-PRE, in force from 02/01/2025, with "franquia de 10
    (dez) mil usuários consentidos por mês e piso mensal" (an allowance of 10,000
    consenting users a month and a monthly floor);
  - the launch reference price in the webinar deck, R$ 6,00 per CPF per year.

**Renda Variável + Tesouro Direto:**

- Band 1, from 1 to 10,000 connections: "Piso mensal de R$ 500,00 (sem cobrança
  por conexão)". That is a R$ 500 monthly floor with no per-connection charge.
- Further bands run from R$ 0,27 down to R$ 0,20 per connection.

**Renda Fixa** is optional and only with RV+TD:

- "Taxa de licenciamento mensal de R$ 4.000,00 + R$ 0,35 / conexão" in band 1.
  That is a R$ 4,000 monthly licence fee plus R$ 0.35 per connection.
- "A partir de 01/01/2027, as informações de renda fixa … passarão a ser
  disponibilizadas pelas APIs somente aos licenciados que aderirem ao pacote de
  Renda Fixa." In translation: from 01/01/2027, fixed-income data is served only
  to licensees who join the fixed-income package.

**New data in scope**: "preço unitário atualizado, preços de eventos e preços de
aquisição/venda". That is the updated unit price, event prices, and
acquisition/sale prices.

### 5.4 Data — VERIFIED (webinar deck)

**The APIs:**

- **Guia**: tells the licensee which documents (CPFs) changed on a date.
- **Posição**: "extrato do saldo do investidor por ativo" (the investor's balance
  per asset), including liens.
- **Movimentação**: "todos os movimentos de débito e crédito" (all debit and
  credit movements), covering:
  - custody: transfers and trade settlement;
  - "Eventos Corporativos > E.g.: Pagamento de dividendo, grupamento,
    desdobramento" (corporate events, e.g. dividend payment, reverse split,
    split);
  - securities lending.
- **Ofertas Públicas**: public offerings.
- **Garantias**: collateral.
- **Eventos Provisionados**: provisioned dividends, JCP and rendimentos.
- **Negociação de ativos**: "Todas as negociações de renda variável … dia a dia"
  (every variable-income trade, day by day).

**Products covered:**

- shares, units, BDRs, FIIs, ETFs, FIP;
- derivatives and gold;
- all Tesouro Direto;
- bank funding (CDB, RDB, LCI, LCA, LF, LC);
- CRI, CRA, debêntures.

**Freshness and history:**

- The data is D-1, "a partir das 8h" (from 8 a.m.).
- "Os dados disponíveis … iniciam em 01/11/2019 … atualmente sem expurgo de
  dados." In translation: the data starts on 01/11/2019 and is currently never
  purged.

**Built on Open Banking Brasil patterns** (from the webinar): "OAuth, Mutual
Authentication, JWT". The general API guide
(https://www.b3.com.br/data/files/2B/41/CC/5D/10F42610D290A226790D8AA8/APIs-B3-Visao-Geral-versao-1.0.pdf)
names OAuth2 with OpenID Connect.

### 5.5 Consent — VERIFIED (webinar)

- **Granting:** the investor logs into the Área do Investidor "através de CPF e
  senha" (with CPF and password) and authorises the licensee.
- **Revoking:** "Não é possível cancelar o consentimento via tela do contratante"
  (consent cannot be cancelled from the licensee's screens). Revocation happens
  only at B3.
- **Duration:** the deck mentions a 12-month subscription renewal by the licensee
  ("B3 não renova a subscrição de 12 meses"), with an asterisk: "Alternativa do
  modo de descadastramento ainda em discussão" (the de-registration mechanism is
  still under discussion). So the current consent duration is **UNCLEAR**.

### 5.6 How the consumer apps get it — VERIFIED

B3's "Soluções para o mercado" page
(https://b3.com.br/pt_br/produtos-e-servicos/central-depositaria/canal-com-investidores/solucoes-para-o-mercado/)
lists companies "que tenham contratado a nossa API" (that have contracted our API).
The list includes gorila.com.br, kinvo.com.br, investidor10.com.br,
statusinvest.com.br, myprofitweb.com, dividendos.me, velotax.com.br, Bradesco and
BB, among about 54.

The page presents these as companies using the integration. It does not say
that each one consumes the API specifically. The path it describes is a
commercial B3 licence, which is not open to a self-hosted individual at any
reasonable cost.

**Pluggy has no B3 connector documented today.** The Investment docs mention a "CEI
B3 Connector" only in passing, on one field. No B3 connector appears in Pluggy's
coverage tables. Status is UNCLEAR.

### 5.7 B3 market-data products (UP2DATA, B3 for Developers)

- **B3 for Developers**
  (https://www.b3.com.br/pt_br/market-data-e-indices/servicos-de-dados/b3-for-developers/)
  lists only "Recebíveis de Cartão" and "Área Logada do Investidor" as APIs, both
  licensed. No free tier is mentioned.
- **UP2DATA** is a market and reference-data distribution product. Its corporate
  events channel covers dividends, JCP, bonificação, subscrição and BDR events (CE
  018/2019, seen in search). It carries no per-investor data.
- Whether an individual may contract UP2DATA is UNCLEAR. Its commercial policy
  PDFs exist but were not read. As a source of split and dividend reference data,
  Yahoo already covers it for Khipu.

---

## 6. Option C: file-based fallbacks

### 6.1 B3 Área do Investidor export

- **What is VERIFIED.** B3's 2022 income-tax guide
  (https://b3.com.br/data/files/15/64/1A/AD/CDD8F710C3D7B7F7AC094EA8/Material_IR22_Area_logada_v4.pdf)
  documents the download on the reimbursement and proventos screens: "Você pode
  baixar os dados em formato PDF ou Excel clicando no ícone amarelo de download"
  (you can download the data as PDF or Excel with the yellow download icon).
- **What is SECONDARY.** That every screen exports, including Posição,
  Movimentação and Negociação, rests on a Safra article
  (oespecialista.safra.com.br), not on a B3 page.
- **What is UNCLEAR.** The column headers of each Excel were not found in any
  primary source. Download samples before writing a parser.
- **What the export offers over Open Finance:**
  - history from 11/2019, against 12 months;
  - corporate events (desdobramento, grupamento) in Movimentação. This is
    inferred from B3's description of the API, not seen in an export, and must
    be confirmed with samples (Q7);
  - one consolidated view across every broker.
- **What it lacks:** the broker's fees. Those live on the nota de corretagem.
- **Fixed income** was added to the Área do Investidor on 23/10/2025 (B3 news), with
  "cofrinhos/caixinhas" excluded.

### 6.2 Broker notas de corretagem (PDF)

The regulated Open Finance broker-note schema (§ 2.1) shows the fields a nota
carries: note number, gross value, brokerage, settlement, registration and ANA
fees, exchange fee, custody, taxes, IRRF and net value.

No primary source for the PDF layout itself was fetched. It is **UNCLEAR** whether
the layout is standard across brokers. Fees are per note, not per trade, so
spreading them across trades is a decision Khipu would have to state.

### 6.3 Nubank OFX/CSV

These fields are internal, from `src/lib/sources/adapters/nubank.ts` ("VERIFIED
against a monthly export" in that file, not re-verified here):

- **CSV**: `Data, Valor, Identificador, Descrição`. It has no currency, balance or
  account number.
- **OFX**: `CURDEF` BRL, `LEDGERBAL`, `BANKACCTFROM`, and `FITID`, which equals the
  CSV's `Identificador`.

The fatura (card bill) is a separate export. Its CSV has no identifier.

---

## 7. How each option sits in Khipu

Judged against AGENTS.md § Non-negotiables, § Broker data and § Market data.

### Meu Pluggy as an ADR-0016 Aggregator

- **Port operations:**
  - "list institutions" becomes the items the user's application can see;
  - "start/complete consent" happens outside Khipu (Q2);
  - "fetch" uses `/accounts`, `/transactions`, `/investments`,
    `/investments/{id}/transactions`;
  - "end" is `DELETE /items/{id}`, plus revocation at the bank or at Meu Pluggy.
- **Capabilities:**
  - accounts and transactions;
  - balances `"reports"`;
  - holdings `"reports"`: Open Finance gives the institution's quantity at a
    reference date.
- **Trade history is 12 months, and only for positions active at first
  connection.**
  - **Returns** (AGENTS.md: "Returns need trade history, not today's positions")
    are defensible only inside that window, or where an older history comes from
    a file.
  - **Cost basis:** use `amountOriginal` where present and say it is the
    institution's figure. Never use Pluggy `value`.
- **Signs:**
  - Pluggy `quantity` and the regulated `transactionQuantity` are unsigned.
    Direction comes from the type (BUY/SELL, COMPRA/VENDA).
  - Do not apply the regulated `type` (`ENTRADA`/`SAIDA`) to dividends (§ 2.1).
  - This is the "Sell quantities … double-negate" trap in reverse: here, a
    missing sign.
- **Splits.** Neither Pluggy nor Open Finance Brasil has a split type. If Khipu
  restates past quantities from trades, B3 splits must come from the price
  provider (Yahoo `splits`, which `.SA` tickers use) or from the B3 Movimentação
  file. They do not come from this feed.
- **`priceFactor`.** It must divide every unit price before a price-times-quantity
  calculation. A price per lot of 1,000 is a 1,000× error.
- **Currency:** `currencyCode` is optional on a Pluggy Investment. Refuse a
  position without one rather than default it.
- **Idempotency:** `(account_id, external_id)` on Pluggy `id` or `providerId`.
  Both have documented instability (§ 3.6). Measure across a renewal (Q3).
- **ADR-0015 Route keys.** Brazilian accounts have no IBAN. Open Finance identifies
  accounts by `compeCode`, `branchCode`, `number` and `checkDigit`. Whether Pluggy
  exposes them in a form that matches the Nubank OFX `ACCTID` (`11122233-4`) is
  UNCLEAR. It decides whether the Nubank file Route and the Aggregator Route land
  on one account (Q4).

### B3 Área do Investidor API

If it were ever contracted, it would be a plain `SourceAdapter` of kind `"api"`:

- one Source, B3;
- holdings `"reports"` from Posição;
- trades from Negociação;
- corporate events and proventos from Movimentação.

For one person it is out of reach on cost (§ 5.3).

### B3 Excel and notas

File adapters (`kind: "csv"`/`"pdf"`), the existing pattern:

- **Holdings.** `"reports"` from a Posição export, or `"derives"` from
  Negociação plus Movimentação. The Negociação route needs the full history from
  11/2019, or it hits the AGENTS.md trap "A partial export produces confidently
  wrong valuations".
- **Reconciliation.** `reconcilePositions()` should compare a derived position
  against the Posição export, B3's own figure.

---

## 8. Comparison and recommendation

### 8.1 Comparison

| Option | Individual access | Cost | Banking | Investment coverage | Positions / trades | Consent |
|---|---|---|---|---|---|---|
| **Pluggy via Meu Pluggy** | **Yes, VERIFIED** (personal use, ≤ 5 connections, no commercial use) | Free | Accounts, transactions with counterparty, cards, bills | Open Finance: equities, BDR, FII, ETF, CDB/LCI/LCA, Tesouro, funds at Nubank, XP, Rico, Clear, BTG, Íon, Inter, Itaú… (not Avenue) | Positions **and** trades (12 m), fees per trade | Bank consent: no expiry under Pluggy's general default (Meu Pluggy's own setting not stated). Meu Pluggy app authorisation: 1 year. Pluggy syncs every 24 h, no manual refresh |
| Pluggy paid plan | Company plan via Sales; CNPJ not stated | from R$ 2.500/month | same plus direct connectors | plus Avenue (direct) | same | per item, webhooks |
| Belvo / Celcoin / Klavi / Iniciador / Quanto | UNCLEAR, B2B by all evidence | UNCLEAR (Belvo ~R$ 6k/month, SECONDARY) | Open Finance | Belvo has Brazil investment schemas | UNCLEAR | Open Finance |
| B3 Área do Investidor API | UNCLEAR; contract plus security self-assessment | R$ 500/month floor (RV+TD); +R$ 4.000/month plus R$ 0,35/connection for RF (from 01/2027) | none | Everything held at B3, every broker, since 11/2019, including corporate events | Positions **and** trades **and** events | Granted and revoked only at B3; duration UNCLEAR |
| B3 Área do Investidor Excel | Yes (own login) | Free | none | as above, minus fees | Positions, trades, movements (headers UNCLEAR) | none (manual download) |
| Notas de corretagem PDF | Yes | Free | none | per broker | Trades plus fees | none |
| Nubank OFX/CSV (built) | Yes | Free | Nubank conta | none | none | none |

### 8.2 Ranked recommendation

**(1) Brazilian bank accounts.** Build the Meu Pluggy implementation of the
ADR-0016 Aggregator port first. It is the only VERIFIED free, individual,
regulated path. Before building, settle three things:

- (a) how Khipu presents "sync now" when the source refreshes itself daily; this
  needs an ADR-0017 note;
- (b) the `itemId` renewal behaviour;
- (c) the Route key against the existing Nubank OFX accounts (ADR-0015).

Keep the Nubank OFX adapter as the file Route and as the fallback when the five
connections run out.

**(2) Brazilian investments.**

- **(a) Meu Pluggy investments**, read through the same Connection, for current
  positions (`"reports"`) and the last 12 months of trades and proventos, at
  every Open Finance broker the reader has connected. It must ship with:
  - the `value` versus `amountOriginal` mapping;
  - the `priceFactor` division;
  - a refusal on a missing currency;
  - an on-screen statement that trade history starts 12 months before the first
    connection.
- **(b) A B3 Área do Investidor Excel file adapter** for full history from 11/2019
  and for corporate events. That is the only affordable source that makes returns
  and cost basis older than a year defensible. Build it after obtaining real
  samples of the Negociação, Movimentação and Posição exports.
- **(c) Notas de corretagem** only if per-trade fees matter beyond what Open Finance
  already returns for the last 12 months.
- **Not now:** the B3 API (cost) and the other aggregators (B2B, unknown terms).

**Keep as file import:** Nubank OFX, B3 Excel exports and notas. Avenue stays file
or manual. It has no regulated connector, and it is UNCLEAR whether Meu Pluggy
offers its direct one (Q1).

### 8.3 Open questions (need a real sign-up)

- **Q1.** Sign up at meu.pluggy.ai and dashboard.pluggy.ai and connect one bank.
  - **First, check whether a non-resident account holder is accepted.** Pluggy's
    Terms require residence "de um país onde o Serviço está disponível". If that
    excludes a reader, recommendation (1) falls for them.
  - Confirm investments come through the MeuPluggy connector.
  - Check whether the 5-connection cap counts a bank and its investment connector
    (for example BTG 675 and 614) separately.
  - Check which connector Meu Pluggy uses for each bank (regulated or direct), and
    whether it offers Avenue.
- **Q2.** Can the user's own application open Pluggy Connect on the MeuPluggy
  connector from inside Khipu, using its own connect token? Or does linking only
  happen on the Dashboard's Demo page? Ask meu-suporte@pluggy.ai.
- **Q3.** Across a Meu Pluggy renewal, do transaction `id` and `providerId`
  survive? Measure on a real renewal, or ask Pluggy.
- **Q4.** Does the Pluggy Account expose branch, number and check digit in a form
  that matches the Nubank OFX `ACCTID`? This decides the ADR-0015 key.
- **Q5.** Does "no commercial use" permit a self-hosted, free, open-source app
  whose Members each bring their own Meu Pluggy? The terms are silent; ask Pluggy
  in writing.
- **Q6.** If Khipu is ever offered as a service: under RC 21/2026 art. 36, which
  role would Khipu play, and what does Pluggy's paid plan contract require?
  Email sales@pluggy.ai.
- **Q7.** Download real B3 Área do Investidor Excel exports (Posição,
  Movimentação, Negociação, Proventos) to fix headers and sign conventions.
- **Q8.** B3: may a pessoa física contract the API, and what is the current
  consent duration? Email contratacao@b3.com.br. This only matters if cost ever
  stops being the blocker.
- **Q9.** Belvo: is there a personal or low-volume tier, and do its terms allow
  per-user applications? Email sales.

---

## 9. Corrections to existing code comments

These concern the header block of `src/lib/sources/adapters/nubank.ts`.

| Claim in `nubank.ts` | Finding |
|---|---|
| "Nubank has never published [an API] for personal accounts." | No primary source found that contradicts it. Nubank is an Open Finance data holder (Pluggy connector 612), which is not a personal API. **Stands, UNCLEAR as a negative.** |
| "consuming it requires BCB authorisation" | **VERIFIED** for *direct* participation: RC 1/2020 art. 1º, art. 2º IV, art. 6º (§ 1.1). |
| "and ICP-Brasil certificates issued against a CNPJ" | Consistent with the Open Finance Brasil certificate standard 2.1 (ICP-Brasil). The "against a CNPJ" detail is SECONDARY (Sensedia). **Stands, with a weaker source.** |
| "there is no path for an individual" | **Wrong.** Pluggy documents Meu Pluggy for individuals: free, "needs no due diligence", personal use, up to 5 connections, through Pluggy, a registered `DADOS` participant (§ 3). |
| "the aggregators that resell it are exactly the intermediary this project does not use" | **Outdated.** ADR-0016 (2026-10-15) adopts an Aggregator port with a per-user application. The sentence now contradicts an accepted ADR. |
| "pynubank has carried a discontinuation notice since Nubank began requiring facial verification in August 2023" | **VERIFIED.** The README says: "Desde agosto de 2023 o Nubank passou a bloquear o acesso aos dados sem a verificação facial". The repository is **not archived** (last push 2026-12-07), so "carries a notice" is the accurate wording and "dead" is not. |
| "every Node port died in the same window" | **Partly wrong on dates.** `Astrocoders/nubank-api`, the JS client pynubank says it was based on, was last pushed on 2019-02-10, four years before that window. Other Node ports were not surveyed: UNCLEAR. |

Suggested rewrite of that paragraph, for whoever edits the file:

> "There is no Nubank API for personal accounts. Open Finance Brasil needs a
> BCB-authorised receiver, but an individual can read their own Nubank through
> Pluggy's free personal-use tier, Meu Pluggy. That is the Aggregator Route
> (ADR-0016, `docs/research/brazil-open-finance-b3-research.md`). This file
> adapter remains the file Route."

---

## Sources (all fetched 2026-12-13)

### Regulation and Open Finance Brasil

- https://normativos.bcb.gov.br/Lists/Normativos/Attachments/51028/Res_Conj_0001_v10_L.pdf (consolidated to RC 21/2026)
- https://github.com/OpenBanking-Brasil/openapi, `swagger-apis/`:
  - `variable-incomes/1.3.0.yml`
  - `bank-fixed-incomes/1.1.0.yml`
  - `credit-fixed-incomes/1.1.0.yml`
  - `treasure-titles/1.1.0.yml`
  - `funds/1.1.0.yml`
  - `consents/3.3.1.yml`
  - `accounts/2.4.2.yml`
- https://data.directory.openbankingbrasil.org.br/participants (participants JSON)
- https://openfinancebrasil.atlassian.net/wiki/spaces/OF/pages/246054913 (search snippet only)
- https://docs.sensedia.com/en/open-finance-guide/Latest/certificados.html (SECONDARY)

### Pluggy

- https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use.md
- https://docs.pluggy.ai/en/docs/get-started/contact.md
- https://docs.pluggy.ai/en/docs/get-started/multi-tenant-applications.md
- https://docs.pluggy.ai/en/docs/connections/consents.md
- https://docs.pluggy.ai/en/docs/open-finance/considerations-faq.md
- https://docs.pluggy.ai/en/docs/open-finance/rate-limits.md
- https://docs.pluggy.ai/en/docs/open-finance/institutions-coverage.md
- https://docs.pluggy.ai/en/docs/open-finance/investments.md
- https://docs.pluggy.ai/en/docs/products/investments.md
- https://docs.pluggy.ai/en/docs/products/investment-transactions.md
- https://docs.pluggy.ai/en/docs/connections/investments-coverage.md
- https://docs.pluggy.ai/en/docs/connections/open-finance-vs-direct-fields.md
- https://docs.pluggy.ai/en/docs/connect-widget/authentication.md
- https://www.pluggy.ai/precos
- https://www.pluggy.ai/docs/termos-e-condicoes-de-uso.pdf
- https://meu.pluggy.ai/api-guide
- https://github.com/pluggyai/meu-pluggy

### B3

- CE 032/2022-VPC
- Ofício Circular 073/2026-VPC
- Material Webinar (APIs Nova Área Logada)
- APIs B3 Visão Geral 1.0
- Material IR22 Área logada v4
- Integrações da Área do Investidor page
- Soluções para o mercado page
- Área do Investidor page
- B3 for Developers page
- News of 20/05/2025 and 23/10/2025

The URLs are inline above.

### Others

- https://developers.belvo.com/docs/api-environments
- https://belvo.com/?p=10656
- https://github.com/andreroggeri/pynubank (README and repository metadata)
- https://github.com/Astrocoders/nubank-api (metadata)
- SECONDARY:
  - Finsiders Brasil (Pluggy ITP licence; Klavi, Celcoin, Iniciador profiles)
  - Mobile Time 26/10/2023
  - InfoMoney (Open Investment)
  - TabNews post on Banco MCP
  - Safra "O Especialista"
