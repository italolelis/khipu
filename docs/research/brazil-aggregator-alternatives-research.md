# Brazil: alternatives to Meu Pluggy for reading one's own accounts — primary-source research

What this is: a second fact-finding pass that extends § 4 of
`brazil-open-finance-b3-research.md` ("other Open Finance aggregators"). The
first pass found one free, sanctioned path for a private individual, Meu Pluggy.
It also found a clause in Pluggy's Terms that may shut that path for someone
who holds Brazilian accounts but lives abroad. This pass asks what else exists:
a licensed aggregator, a reseller, a bank's own API or an open-source tool that
a person (not a company) can sign up for, bringing their own credentials, to
read their OWN Brazilian accounts read-only from a self-hosted app. It
describes the options and takes no decision. The decisions belong in an ADR.

Researched 2026-12-21. Every page was fetched that day. Where a WebFetch summary
was lossy, the page was downloaded with `curl` and quoted from the text. Pages
that could not be read are listed in § 12.

Confidence convention, as in `brazil-open-finance-b3-research.md`:

- **VERIFIED**: a primary source states it directly. A primary source is the
  vendor's own docs, terms, pricing page, repository or machine-readable
  endpoint, or the regulator's own text.
- **VENDOR CLAIM**: stated by a small reseller about itself and not checked
  against the service behind it. This label is used where a vendor's marketing
  is the only primary source and its claim cannot be verified.
- **UNCLEAR**: the primary source is silent or ambiguous. The absence is the
  finding, and nothing has been guessed to fill it.
- **SECONDARY**: found only in news, blogs, forums or third-party listings.
  Called out every time.

Portuguese quotations are given with an English translation in brackets.

---

## Summary: the findings that change scope

1. **Pluggy's residence clause binds the END USER, not only Pluggy's direct
   customers.** So every product built on Pluggy inherits it. VERIFIED, from
   the Terms PDF (§ 2.1):
   - The Terms call the person "Usuário" and say Pluggy "presta Serviços ao
     Usuário e a seus clientes ("Empresa")" [provides services to the User and
     to its clients ("Company")].
   - Pluggy reads accounts "para fins da prestação do serviço proporcionado pela
     Empresa ao Usuário" [to provide the service the Company offers the User].
   - The condition "ser residente de um país onde o Serviço está disponível" [be
     resident in a country where the Service is available] therefore applies to
     anyone whose bank is read through Pluggy.

   That includes Lunch Flow, Actual Budget's Pluggy sync and Polp's older
   accounts, and Banco MCP if its own "via Pluggy" is accurate. Moving to one
   of them does not get around the clause.
2. **The clause names no country list, and what Pluggy's sign-up actually checks
   is a CPF.** The Terms say only "a country where the Service is available" and
   name no country. UNCLEAR: no list was found in the Terms, the pricing page,
   the personal-use guide or Meu Pluggy's API guide. Meu Pluggy's API guide asks
   the person to "confirme seu CPF se solicitado" [confirm your CPF if asked].
   Whether a non-resident with a CPF is refused is therefore UNCLEAR, not
   confirmed. The first thing to try is still Meu Pluggy (§ 10).
3. **One free, regulated path does not run through Pluggy: Cumbuca's "Open
   Finance Data MCP".** VERIFIED from Cumbuca's own page (§ 3):
   - Cumbuca is a Banco Central-authorised payment institution (ITP).
   - The tool is free and needs no Cumbuca account.
   - Consent is your CPF plus a choice of bank, authorised in the bank's own
     app.

   It is narrow. Its listed data is statements and credit cards only, with no
   investments, and its stated restriction is "1 conta por vez" [one account
   at a time]. It is also built to be used from an AI assistant. A self-hosted
   app would have to talk MCP to it, and whether a program other than an
   assistant may use it is UNCLEAR.
4. **Every licensed aggregator with a real API for Brazil is company-only.**
   VERIFIED for each:
   - Belvo: "Client: qualified company"; production from USD 1,000 a month
     (§ 4).
   - Pluggy's paid plans: from R$ 2.500 a month after a 15-day trial (§ 2).
   - Polp: "Não são aceitas contratações por pessoas físicas" [contracts with
     individuals are not accepted] (§ 5).
   - Cumbuca's data product: due diligence, NDA and contract, no self-service
     sign-up (§ 3).

   Celcoin, Klavi and Iniciador present themselves as B2B on their homepages;
   Quanto and TecBan could not be read. Their terms and pricing were not found,
   so all five are UNCLEAR (§ 6).
5. **The global aggregators do not cover Brazil.** VERIFIED for each:
   - Plaid's API country enum has no BR.
   - Tink's market list is 18 European countries.
   - Fintoc covers Chile and Mexico.
   - Finerio covers Chile, Mexico, Colombia, Peru and Guatemala.
   - Salt Edge's own coverage endpoint lists exactly ONE Brazilian provider,
     Itaú, with `"connection_type": "screen_scrapping"` (§ 7).
   - SnapTrade's public brokerage list has no Brazilian broker.
6. **No large bank's developer portal offers an individual (PF) a statement API
   that could be confirmed.** Banco Inter's portal is titled "Portal do
   desenvolvedor Inter Empresas" [Inter Business developer portal], and an
   integration is created under "Soluções para sua empresa" [Solutions for your
   company]. That is VERIFIED. Its PF accounts get no API that could be found,
   which is UNCLEAR. The other banks' portals refused automated fetches (§ 8).
7. **A question that applies to every vendor is not answered by any vendor:**
   does an account that has become a *conta de domiciliado no exterior* (a
   non-resident account) stay in Open Finance, and can consent be given in the
   bank's app from abroad? If either answer is no, no aggregator helps, and the
   Pluggy clause is not the real blocker. UNCLEAR, open question A1.
8. **Pluggy has changed its personal-use flow since 2026-12-13.** VERIFIED:
   Pluggy's guide now says personal API access is set up "directly in Pluggy
   Passport (Meu Pluggy)", and that "Passport creates the application for your
   personal API access automatically". No Dashboard sign-up and no MeuPluggy
   connector is needed. The "up to 5 connections" line is no longer in that
   guide, but the pricing FAQ still cites "limite de 5 conexões ativas por
   titular" [limit of 5 active connections per account holder]. Third-party
   guides (Actual Budget, Lunch Flow) still describe the old flow through the
   Dashboard. Use Pluggy's guide.
9. **A follow-up the same day (§ 13) found no further free, Enable-Banking-shaped
   path.** The new leads are a paid Pluggy reseller (Open Finance MCP, R$ 49 a
   month per CPF, VENDOR CLAIM), an AI-only protocol with no published terms
   (Pierre MCP, SECONDARY) and a B2B API (TecnoSpeed PlugBank, SECONDARY).
   § 13 also records three answers that bear on choosing Pluggy:
   - Connecting to Open Finance directly is closed to an individual.
   - Pluggy documents no B3 connector; B3 positions arrive through the brokers.
   - Meu Pluggy is read-only. What is known and unknown about trusting Pluggy
     is set out there too.

---

## 1. What is being looked for

The shape that ADR-0016 accepts and Enable Banking provides in Europe:

- a licensed third party reads the bank under a Consent the reader gives at the
  bank;
- each reader brings their own application (credentials), so Khipu is never a
  data recipient for anyone else;
- the port is `banks(country)`, `startConsent()`, `completeConsent()`,
  `fetch(consent, { since })`, `endConsent()` and `checkApplication()`, with
  booked rows only and error KINDS rather than HTTP statuses
  (`src/lib/aggregators/types.ts`);
- a sync starts only when the reader presses Sync (ADR-0017), so the vendor
  must allow an on-demand fetch, or at least not forbid one.

The nine questions asked of each option:

1. whether an individual can sign up without a CNPJ;
2. whether Brazilian residence or only a CPF is required;
3. the cost for one to five connections;
4. whether access is regulated Open Finance or credential scraping;
5. coverage of the big banks and brokers: Nubank, Itaú, Bradesco, Banco do
   Brasil, Caixa, Santander, Inter, C6, BTG and XP;
6. how much history is available;
7. whether investments are covered;
8. how long consent lasts, and whether a manual refresh is possible;
9. how well the API shape fits the port.

---

## 2. Pluggy (paid plans) and Meu Pluggy: what changed

### 2.1 The residence clause, read in full

Pluggy's "Termos e Condições de Uso" (PDF,
`https://www.pluggy.ai/docs/termos-e-condicoes-de-uso.pdf`) — VERIFIED:

> "Ao usar nossos Serviços, você ("Você", "Seu", "Usuário") estará sujeito aos
> presentes Termos." [By using our Services, you ("You", "Your", "User") are
> bound by these Terms.]

> "Para usar os Serviços da PLUGGY, Você precisa (1) ter o poder de celebrar um
> contrato vinculativo conosco e não ser impedido de fazê-lo por qualquer lei; e
> (2) ser residente de um país onde o Serviço está disponível." [To use
> PLUGGY's Services, You must (1) be able to enter a binding contract with us
> and not be barred from doing so by any law; and (2) be resident in a country
> where the Service is available.]

> "A PLUGGY presta Serviços ao Usuário e a seus clientes ("Empresa") … A Pluggy
> se limita a acessar, diretamente ou por meio de parceiros regulados pelo Banco
> Central do Brasil, as instituições financeiras em modo leitura utilizando os
> dados credenciais informados pelo Usuário para coletar os dados necessários
> para fins da prestação do serviço proporcionado pela Empresa ao Usuário"
> [PLUGGY provides Services to the User and to its clients ("Company") …
> Pluggy only accesses, directly or through partners regulated by the Banco
> Central, the financial institutions in read mode using the credential data
> the User provides, to collect the data needed for the service the Company
> provides to the User].

What this establishes:

- The "Usuário" is the person whose accounts are read, and a Pluggy customer is
  the "Empresa". So these are END-USER terms, and the residence condition
  travels with every product built on Pluggy. VERIFIED.
- The Terms are governed by Brazilian law, and no list of countries where "the
  Service is available" was found in them or anywhere else read. UNCLEAR.
- Whether Pluggy reads "a country where the Service is available" as "Brazil",
  or as anywhere it can be reached, is UNCLEAR. It is open question A2.
- The Terms' own wording ("dados credenciais informados pelo Usuário"
  [credentials the User provides]) still covers credential scraping, as the
  first report noted.

`meu.pluggy.ai/termos`, `meu.pluggy.ai/terms` and `www.pluggy.ai/termos-de-uso`
all returned 404. No separate set of terms for Meu Pluggy was found.

### 2.2 The personal-use path today

`https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use.md` — VERIFIED:

> "You do not need to sign in to the Pluggy Dashboard or manually link the
> MeuPluggy connector. Passport creates the application for your personal API
> access automatically."

The steps it gives:

1. sign in to meu.pluggy.ai;
2. authorise the bank connections;
3. open "Acesso à API";
4. select the connections;
5. receive a Client ID, a Client Secret and an itemId.

The older path through a Dashboard connector still exists. The guide says THAT
authorisation "lasts one year", is visible as `consentExpiresAt` on the item,
lapses to `USER_AUTHORIZATION_EXPIRED`, and is renewed only through the
Dashboard Demo: "An update triggered by the API or by the automatic sync cannot
renew it". VERIFIED for the Dashboard path. The guide says nothing on expiry
for the new Passport path (UNCLEAR). Its wording, "an update triggered by the
API", suggests an on-demand update call exists. That would soften the first
report's "cannot be updated manually"; it is UNCLEAR whether the personal key
may call it (open question A10).

`https://meu.pluggy.ai/api-guide` (Portuguese) — VERIFIED:

- "Entre e confirme seu CPF se solicitado. Crie um time pessoal…" [Sign in and
  confirm your CPF if asked. Create a personal team…]
- "Novas conexões não são compartilhadas automaticamente" [New connections are
  not shared automatically]: each one has to be ticked.
- `GET /v2/items` returns an empty list for personal access. The itemId has to
  be copied by hand.
- "É gratuito? Sim, para ler os seus próprios dados, para uso pessoal. Usar
  dados de outras pessoas ou para fins comerciais exige um plano pago." [Is it
  free? Yes, to read your own data, for personal use. Using other people's
  data, or commercial use, needs a paid plan.]

### 2.3 Paid plans

`https://www.pluggy.ai/precos` — VERIFIED:

- "Dados" [Data] starts at R$ 2.500/mês [a month] for up to 500 active
  connections.
- There is a 15-day free trial "em ambiente de produção" [in production] with
  real accounts and no card. When it ends, connections pause and data is kept
  for 30 days.
- The page itself points individuals back to Meu Pluggy: "Se quiser continuar
  acessando apenas seus próprios dados bancários via API (uso pessoal), é
  possível fazer isso gratuitamente via conector MeuPluggy" [If you only want
  to keep reading your own bank data through the API (personal use), you can
  do it free through the MeuPluggy connector].
- The FAQ cites "limite de 5 conexões ativas por titular" [a limit of 5 active
  connections per account holder].

A paid plan is the same company under the same end-user terms (§ 2.1). It buys
nothing for a non-resident that Meu Pluggy does not, and it costs a company's
price.

**The nine questions for Pluggy**, unchanged from the first report except where
noted:

1. No CNPJ is needed for Meu Pluggy (VERIFIED).
2. The residence clause applies; a CPF is what sign-up checks (VERIFIED).
   Whether residence is enforced is UNCLEAR.
3. Meu Pluggy is free; paid plans start at R$ 2.500 a month (VERIFIED).
4. Access is Open Finance where the bank supports it, and the Terms allow
   credential reading (VERIFIED). Which connector is used for each bank is
   UNCLEAR.
5. Coverage is broad. See the first report.
6. History is 12 months under Open Finance rules.
7. Investments are covered, per Meu Pluggy's guide (first report).
8. Pluggy syncs every 24 h. The first report found that items "cannot be
   updated manually"; today's guide mentions "an update triggered by the API",
   so this is UNCLEAR for the Passport path (A10). The Dashboard authorisation
   lasts one year (VERIFIED); the Passport one is UNCLEAR.
9. The fit is close. See § 7 of the first report.

---

## 3. Cumbuca: "Open Finance Data MCP" (and its company product)

Cumbuca describes itself as a "Instituição de Pagamento regulamentada pelo
Banco Central do Brasil, na modalidade Iniciador de Transação de Pagamento
(ITP)" [payment institution regulated by the Banco Central, in the payment
initiator category]. VERIFIED, from `https://www.cumbuca.com/llms.txt` and the
footer of each page. It is not built on Pluggy. Its llms.txt says it sells
"proxy" access to Open Finance under its own licence.

### 3.1 The company product: not for individuals

`https://www.cumbuca.com/llms.txt` — VERIFIED:

> "A documentação técnica e os endpoints não são públicos: são entregues ao
> cliente depois do onboarding, que inclui due diligence, NDA e contrato. Não há
> sandbox público nem cadastro self-service." [The technical documentation and
> endpoints are not public: they are given to the client after onboarding,
> which includes due diligence, an NDA and a contract. There is no public
> sandbox and no self-service sign-up.]

### 3.2 The free tool: Open Finance Data MCP

`https://www.cumbuca.com/ferramentas/open-finance-data-mcp` (read as Markdown
via `.md`) — VERIFIED unless marked:

- **Who can use it.** "A autorização é segura e feita através do seu banco, sem
  criar conta na Cumbuca." [Authorisation is done securely through your bank,
  without creating a Cumbuca account.] It lists "Cadastro: Não exige"
  [Registration: not required] and "Custo: R$ 0" [Cost: R$ 0].
- **How consent works.** "Informe seu CPF e escolha seu banco. A autorização
  segue o fluxo padrão do Open Finance, regulado pelo Banco Central." [Enter
  your CPF and choose your bank. Authorisation follows the standard Open
  Finance flow, regulated by the Banco Central.] Consent can be revoked "a
  qualquer momento" [at any time].
- **What it reads.** "Dados disponíveis: Extrato bancário + cartão de crédito"
  [Available data: bank statement + credit card]. Investments are not listed.
- **Its stated limit.** "Restrição atual: 1 conta por vez (Apenas contas de sua
  titularidade (CPF))" [Current restriction: one account at a time (only
  accounts in your own name, by CPF)]. "No roadmap: Múltiplas contas e bancos"
  [On the roadmap: multiple accounts and banks].
- **Storage.** "Os dados que você consulta via MCP não ficam armazenados nos
  nossos servidores" [The data you query through the MCP is not stored on our
  servers]. Each query reads Open Finance live.
- **Who it is for.** The page names "Desenvolvedores: Veja na prática como
  funcionam as APIs do Open Finance com os seus próprios dados" [Developers:
  see how the Open Finance APIs work in practice with your own data], beside
  AI-assistant users. The supported clients it lists are ChatGPT, Claude,
  Claude Code "e qualquer IA compatível com MCP" [and any MCP-compatible AI].
- **The server's public metadata.** Read with plain GETs; no client was
  registered and nothing was signed up for:
  - The server is `https://mcp.cumbuca.com/mcp`. Without a token it answers
    401 with an `oauth-protected-resource` pointer.
  - The authorisation server is a Keycloak realm,
    `https://idc.cumbuca.com/realms/cumbuca-mcp`. It publishes a
    `registration_endpoint` (dynamic client registration) and supports PKCE
    S256.
  - Its scopes include `offline_access` and `open-finance`.
  - The protected-resource metadata says
    `"tls_client_certificate_bound_access_tokens": true`. What that demands of
    a client that is not Cumbuca's own is UNCLEAR.

**Residence.** Cumbuca's "Termos de Uso dos Serviços"
(`https://www.cumbuca.com/termos-de-uso`) were searched for residence,
"exterior" and eligibility. No residence clause was found. That is not the
same as "no residence requirement", which would be UNCLEAR. The terms say each
Consent states "a finalidade, o prazo de validade, a Instituição Transmissora e
os dados que serão compartilhados" [the purpose, the period of validity, the
transmitting institution and the data shared]. So consent lasts for whatever
period is shown at the bank, and what that period is for this tool is UNCLEAR.

**The nine questions:**

1. An individual needs no CNPJ, and no account either (VERIFIED).
2. A CPF is required (VERIFIED). No residence clause was found.
3. It costs R$ 0 (VERIFIED).
4. Access is regulated Open Finance (VERIFIED).
5. Coverage is "Open Finance participants"; no list is given for this tool
   (UNCLEAR).
6. History: the company product claims "histórico de transações dos últimos 12
   meses" [the last 12 months of transactions] (VERIFIED for that product,
   UNCLEAR for the tool).
7. Investments are not covered (VERIFIED absence).
8. Every query is a live read, so a refresh is on demand by construction. How
   long consent lasts is UNCLEAR.
9. Port fit: consent is OAuth, so it maps onto `startConsent` and
   `completeConsent`. `fetch` would have to call MCP tools whose schemas could
   not be listed without a token. That would make MCP a client-side transport
   in Khipu, which is new. "1 conta por vez" means one Consent per account.
   Whether running the tool from a program rather than an assistant is
   allowed is UNCLEAR, open question A4.

---

## 4. Belvo

**Who may contract.** `https://belvo.com/terms` ("Last Update on January 10th
2025") — VERIFIED:

> "Client: qualified company in the Service Order."
> "Final user: any natural or legal person who maintains a relationship with the
> Client"

An individual can be a "Final user" but not a Client.

**Price.** `https://belvo.com/pricing`, fetched with `curl` (WebFetch returned
404 for the URL with a trailing slash) — VERIFIED:

- Sandbox: free.
- "Launch": "1,000 USD/month … Contact Sales". This is the first tier that
  includes production.
- "Growth": custom pricing.

The page heading is "Find the best plan for your business".
`developers.belvo.com/products/aggregation_brazil/prerequisites-get-started-in-10-minutes.md`
confirms that production access means contacting support.

**Model.** From `aggregation-brazil-introduction.md` — VERIFIED:

- Access is regulated Open Finance. The user consents at the institution
  through the Belvo Hosted Widget.
- "Your application will need to have received the user's CPF (or CNPJ) and
  full name".
- When consent is given, Belvo "automatically retrieves the last 12 months".
- The resources are Owner, Account, Transaction, Bill, Balance, Investment and
  Investment Transaction.
- A `consent_expired` webhook asks for renewal through the My Belvo Portal
  (`meuportal.belvo.com`).
- Deleting a link revokes the consent.

**Refresh limits.** From `aggregation-brazil-data-retrieval-limits.md` —
VERIFIED. These are monthly limits for each CPF or CNPJ:

| Resource | Limit a month |
|---|---|
| Owners | 8 |
| Accounts | 8 |
| Transactions over up to 365 days | 8 |
| Transactions over less than 6 days | 240 |
| Balances | 420 |
| Bills | 30 |
| Investments | 30 |
| Investment transactions | 8 |

Going over a limit returns `operational_limits_reached` (400). On-demand POST
calls exist, so a reader-pressed refresh is possible within these limits.

**Coverage.** From `aggregation-brazil-institutions.md` — VERIFIED:

- The retail Open Finance list includes Banco do Brasil, Bradesco, BTG, Caixa,
  Itaú, Nubank, Santander and XP, with "Historical Data 12" months each.
- **Banco Inter and C6 are not on the list.**
- Investments are not shown for each institution (UNCLEAR).

**The nine questions:**

1. An individual cannot be a Client (VERIFIED).
2. Not applicable.
3. Production costs USD 1,000 a month or more (VERIFIED).
4. Access is regulated Open Finance (VERIFIED).
5. Coverage includes eight of the ten names; Inter and C6 are missing
   (VERIFIED).
6. History is 12 months (VERIFIED).
7. Investments are covered as a resource (VERIFIED).
8. Refresh is on demand within the monthly limits; renewal goes through My
   Belvo Portal (VERIFIED).
9. Port fit is close: a widget link, then fetch by link. It does not matter,
   because the reader cannot sign up.

---

## 5. Polp

`https://www.polp.com.br/llms.txt` and the homepage — VERIFIED:

- Polp sells an Open Finance API covering accounts, cards, investments (fixed
  income, funds, Treasury titles, equities) and loans, for both PF and PJ
  account holders. It also has an MCP server.
- The sandbox is free. "a produção exige um plano pago" [production needs a
  paid plan], priced as a "plano mensal + valor por consentimento ativo" [a
  monthly plan plus a fee for each active consent]. The figures are not in the
  page's static HTML (UNCLEAR).

`https://polp.com.br/termos` ("Última atualização: 2026-09-28") — VERIFIED:

> "A Polp é uma plataforma exclusivamente B2B. A contratação de qualquer plano é
> restrita a pessoas jurídicas devidamente constituídas e está condicionada à
> posse de CNPJ ativo. … Não são aceitas contratações por pessoas físicas. Caso
> identificada a tentativa de contratação por pessoa física, a conta poderá ser
> encerrada imediatamente, sem direito a reembolso." [Polp is an exclusively
> B2B platform. Any plan may be contracted only by duly constituted legal
> entities holding an active CNPJ. … Contracts with individuals are not
> accepted. If an individual is found trying to contract, the account may be
> closed immediately, with no refund.]

The same terms name its regulated partners:

- Pluggy Brasil IP, "disponível somente para contas criadas antes de
  16/08/2026" [available only for accounts created before 16/08/2026];
- Celcoin IP.

So Polp is a reseller of Celcoin and Pluggy, and it is closed to individuals.

---

## 6. Celcoin, Klavi, Iniciador, Quanto, TecBan

Only the homepages were read. Each is a registered Open Finance data
participant (first report, § 2).

| Vendor | Homepage self-description (fetched) | Individual access | Status |
|---|---|---|---|
| Celcoin | "Todas as oportunidades do Open Finance para o seu negócio" [every Open Finance opportunity for your business] | none found | UNCLEAR, B2B by homepage |
| Klavi | "Open Finance para decisões estratégicas" [Open Finance for strategic decisions] | none found | UNCLEAR, B2B by homepage |
| Iniciador | "Habilite o Open Finance — sem o peso do Open Finance" [enable Open Finance without its weight]; "Contato comercial" [sales contact] | none found | UNCLEAR, B2B by homepage |
| Quanto | homepage unreachable (`curl` 000) | — | UNCLEAR, not read |
| TecBan | homepage returned no readable text | — | UNCLEAR, not read |

Celcoin is also the regulated partner behind Polp (§ 5). Nothing seen suggests
any of the five takes a private individual as a customer. Their terms were not
found, so this is not VERIFIED.

---

## 7. Global aggregators

| Vendor | Brazil? | Evidence |
|---|---|---|
| Plaid | **No** | The `CountryCode` enum in Plaid's OpenAPI (`plaid-openapi/2020-09-14.yml`) is US, GB, ES, NL, FR, IE, CA, DE, IT, PL, DK, NO, SE, EE, LT, LV, PT, BE, AT, FI. VERIFIED. |
| Tink | **No** | The Account Check SDK reference lists 18 markets, all European (AT … GB). VERIFIED. |
| Salt Edge | **One provider, scraped** | Salt Edge's coverage page loads `/backend/v1/countries` and `/backend/v1/providers`. For `country_code=BR` they return one provider, "Itaú" (`itau_br`), `"channel": "non_regulated"`, `"connection_type": "screen_scrapping"`, personal accounts only. Its account natures include investment. VERIFIED, from an undocumented public endpoint behind the site; it is not a contract. |
| Fintoc | **No** | Its docs index: "bank account connections across Chile and Mexico". VERIFIED. |
| Finerio Connect | **No** | "Chile, México, Colombia, Perú y Guatemala". VERIFIED. `docs.finerio.mx` did not respond. |
| Syncfy | **UNCLEAR** | The homepage says "LATAM's leading financial API" and mentions SAT (Mexico). No Brazil was found. |
| Prometeo | **UNCLEAR** | The homepage markets account validation, risk and payments across "más de 110 países" [more than 110 countries]. No aggregation product is visible, and the docs are password-protected. SECONDARY (TechCrunch, 2024): Brazil and Mexico were its largest markets. |
| Yodlee | **UNCLEAR** | No Brazil coverage was found on Yodlee's pages; its coverage URL returned 404. |
| MX, Akoya | **No evidence** | MX's llms.txt has no country or Brazil mention. Akoya runs a US data-access network (homepage). UNCLEAR, treated as no. |
| SnapTrade (brokers) | **No** | `GET https://api.snaptrade.com/api/v1/brokerages` returns 40 brokerages, none Brazilian. VERIFIED. |

Salt Edge is the only global option with any Brazilian coverage. It is one bank,
by screen scraping, and its terms for individuals were not checked. It fails
the "regulated" test this project applies everywhere else.

---

## 8. Direct bank APIs

| Bank | What was found | Status |
|---|---|---|
| Banco Inter | `developers.inter.co` is titled "Portal do desenvolvedor Inter Empresas". "Como criar uma integração Inter Empresas? Acesse Soluções para sua empresa e clique em Nova Integração." [How do I create an Inter Business integration? Open Solutions for your company and click New Integration.] It links to "Conta Digital PJ" [business digital account]. | PJ only: VERIFIED. A PF route: UNCLEAR, none found. |
| Banco do Brasil | `developers.bb.com.br` returned 403 | UNCLEAR, not read |
| Itaú | `developer.itau.com.br` gave no response | UNCLEAR, not read |
| Bradesco | `developers.bradesco.com.br` gave no response | UNCLEAR, not read |
| Santander | `developer.santander.com.br` returned 200, with no PF or PJ wording in its static HTML | UNCLEAR |
| C6 | `developers.c6bank.com.br` returned 403 | UNCLEAR, not read |
| BTG | `developers.btgpactual.com` gave no response | UNCLEAR, not read |

SECONDARY (search results only): every third-party integration of Inter's API
found (Omie, Domínio, Pluggy's "Banco Inter Empresas" tutorial, an MCP server)
is for PJ accounts. Nothing suggests a large Brazilian bank gives a PF customer
API keys to their own statement. Even if one did, it would be one adapter per
bank, the `if (bank === …)` that ADR-0016 exists to avoid.

---

## 9. Resellers and open-source tools

### 9.1 Banco MCP (`github.com/douglac/banco-mcp`)

A hosted, read-only MCP server at `https://api.mcp.ai/banco`. The repository
holds manifests, documentation and skills; the server itself is hosted, not in
the repository. Everything below is a VENDOR CLAIM from its own README and
`docs/`:

- **What it is built on.** "conecte Itaú, Bradesco, Santander, Nubank, Inter,
  BB, Caixa, C6 e mais 30 bancos brasileiros ao seu agente de IA via Pluggy"
  [connect … to your AI agent via Pluggy] (the repository description). The
  privacy page names only an "Agregador Open Finance autorizado pelo Banco
  Central" [an Open Finance aggregator authorised by the Banco Central] and
  says its exact name is shown in the connection flow.
- **Price:**

  | Plan | Price | Banks |
  |---|---|---|
  | Free trial | R$ 0 | 10 questions in 24 h |
  | PF Solo | R$ 19,90/mês | 1 |
  | PF Plus | R$ 29,90/mês | 3 |
  | PF Ilimitado | R$ 49,90/mês | 5, then R$ 9 for each extra |

  Payment is "Cartão de crédito … via Stripe" [credit card through Stripe]
  and "Hoje só BRL (Stripe Brasil)" [only BRL today]. Whether a card issued
  outside Brazil is accepted is UNCLEAR.
- **Tools.** There are 13, including `openfinance_list_transactions`,
  `openfinance_list_investments`, `openfinance_list_investment_transactions`,
  `openfinance_force_sync` and `openfinance_disconnect_bank`.
- **Coverage.** It lists every name on the brief, including Inter, C6, BTG and
  XP. Its FAQ admits "bancos digitais via credenciais" [digital banks through
  credentials] as a fallback "menos estável" [less stable]. So it mixes
  regulated access with scraping.
- **Authentication.** It uses OAuth, or an "agent-auth" page where the person
  copies a token, after a magic-link login.

What it means here:

- If it is on Pluggy, it inherits the clause in § 2.1. It adds a third party
  between the reader and their bank data, one that is not a regulated
  institution itself.
- The only advantages it offers over Meu Pluggy are `force_sync`, if that
  really bypasses Pluggy's 24 h schedule (UNCLEAR), and a paid relationship.
- SECONDARY (TabNews thread): users say it "runs Pluggy under the hood", and
  ask whether it is accredited. No answer was found.

### 9.2 Lunch Flow

`https://lunchflow.app/docs/guides/connections/regions/brazil.md` — VERIFIED:

> "Lunch Flow connects Brazilian bank accounts through **Pluggy** or
> **SnapTrade**." … "Enter your **Client ID**, **Client Secret**, and **Item
> IDs**" … "You are using the free Pluggy MEU platform."

Lunch Flow is a paid wrapper over the reader's OWN Meu Pluggy credentials. Its
pricing is USD 5.49 a month for 4 connections. Its terms allow use "wherever you
are", but the connection to the bank is still Meu Pluggy's, so it sits behind
the same gate. Its "Manual Sync" mode ("nothing runs in the background") is a
Lunch Flow feature and does not change Pluggy's schedule. SnapTrade has no
Brazilian broker (§ 7).

### 9.3 Open-source finance apps

| Project | Brazilian route | Evidence |
|---|---|---|
| Actual Budget | **Pluggy.ai**, experimental | `packages/sync-server/src/app-pluggyai/` and `docs/advanced/bank-sync/pluggyai.md` in `actualbudget/actual`. VERIFIED. The setup takes a Client ID, a Client Secret and Item IDs from Meu Pluggy. Its docs still describe the old Dashboard flow ("you will only be able to connect … while your pluggy.ai trial period is active"), which Pluggy's current guide (§ 2.2) supersedes. |
| Firefly III data importer | **None** | `app/Services` holds Akahu, CSV, Camt, EnableBanking, LunchFlow, Nordigen, SimpleFIN and Sophtron. VERIFIED. Brazil is reachable only through Lunch Flow, and so through Meu Pluggy. |
| Maybe, Sure, ezbookkeeping | **None found** | A GitHub code search for "pluggy" and "belvo" in the Maybe and Sure repositories returned nothing. ezbookkeeping imports files. UNCLEAR, not looked at in depth. |

Every open-source Brazilian bank sync found goes through Meu Pluggy. That is
evidence that Meu Pluggy is the de facto individual path, and it does not
remove the residence question.

---

## 10. Comparison

"Individual" means a person with no CNPJ can sign up. "Port fit" means fit
with ADR-0016 and ADR-0017.

| Option | Individual | Residence | Cost (1–5) | Regulated / scraping | Coverage of the 10 | History | Investments | Refresh | Port fit |
|---|---|---|---|---|---|---|---|---|---|
| **Meu Pluggy** | Yes (V) | Clause, no country list; CPF checked (V) | Free (V) | OF and credentials (V) | Broad (first report) | 12 mo | Yes (first report) | 24 h vendor schedule; manual refresh U for Passport (A10) | Good, apart from refresh |
| **Cumbuca OF Data MCP** | Yes, no account (V) | CPF; no clause found (U) | R$ 0 (V) | OF (V) | Not listed (U) | U | **No** (V) | Live read on each query (V) | OAuth fits; `fetch` over MCP is new; 1 account at a time |
| Banco MCP | Yes, PF plans (VC) | Inherits Pluggy's if on Pluggy (U) | R$ 19,90–49,90/mo (VC) | OF and credentials (VC) | All 10 claimed (VC) | U | Yes (VC) | `force_sync` (VC) | MCP transport; extra intermediary |
| Lunch Flow | Yes (V) | Inherits Pluggy's (V) | USD 5.49/mo (V) | as Meu Pluggy | as Meu Pluggy | as Meu Pluggy | Holdings via Pluggy (V) | Pluggy's schedule | Wrapper; nothing gained |
| Pluggy paid | No (V) | Inherits (V) | R$ 2.500+/mo (V) | OF and credentials | Broad | 12 mo | Yes | 24 h | Good |
| Belvo | **No** (V) | — | USD 1,000+/mo (V) | OF (V) | 8 of 10; no Inter or C6 (V) | 12 mo (V) | Yes (V) | On demand, capped per month (V) | Good |
| Polp | **No**, refused (V) | — | Plan + per consent (V) | OF via Celcoin/Pluggy (V) | U | U | Yes (V) | Webhooks (V) | Good |
| Cumbuca (product) | **No** (V) | — | Contract (V) | OF (V) | U | 12 mo (V) | U | U | — |
| Celcoin, Klavi, Iniciador | U (B2B by homepage) | U | U | OF participants | U | U | U | U | — |
| Salt Edge | U | U | U | **Scraping**, Itaú only (V) | 1 of 10 (V) | U | Account nature "investment" (V) | U | Not regulated |
| Plaid, Tink, Fintoc, Finerio, SnapTrade | — | — | — | — | **No Brazil** (V) | — | — | — | — |
| Inter developer API | **No**, PJ (V) | — | — | Bank API | Inter only | U | U | U | One adapter per bank |

V = VERIFIED, U = UNCLEAR, VC = VENDOR CLAIM.

---

## 11. Recommendation, ranked

1. **Try Meu Pluggy first.** The clause is real, but it names no country, and
   sign-up checks a CPF. A Brazilian with a CPF and Brazilian accounts may
   simply pass. If Pluggy refuses, that refusal is a fact the reader can cite,
   which is better than a guess made in advance. Nothing in this pass found a
   better-shaped path: free, investments, five connections, a key the reader
   owns. The known misfit with ADR-0017 (Pluggy's 24 h schedule) is unchanged.
2. **If Meu Pluggy refuses a non-resident: Cumbuca's Open Finance Data MCP** is
   the only free, regulated path found that does not run through Pluggy and so
   does not carry its clause. It is narrow:
   - one account at a time;
   - statements and cards only, with no investments;
   - built for AI assistants.

   Before any code, three things need settling: whether a self-hosted program
   may use it (A4), what the bound-token flag demands (A5), and how long
   consent lasts. It would make MCP a client transport in Khipu, which belongs
   in the ADR.
3. **Banco MCP only as a paid stopgap**, and only after checking which
   aggregator it names in its connection flow. If that is Pluggy, it carries the
   same clause and adds an unregulated intermediary.
4. **Statement files are the floor** (first report, § 6). They are always
   available, need no residence and no third party, and are already Khipu's
   pattern for banks without an API.

**Ruled out, with the evidence:**

- Belvo, Polp, Pluggy's paid plans and Cumbuca's product take companies only.
  Polp refuses individuals in its own terms.
- Salt Edge reads one Brazilian bank, by scraping.
- Plaid, Tink, Fintoc, Finerio and SnapTrade have no Brazilian coverage.
- Inter's API is for PJ accounts.
- Lunch Flow and Actual Budget are wrappers over Meu Pluggy, not alternatives
  to it.

What would change the ranking: a "no" to A1 rules out every aggregator at
once. A Pluggy statement that non-residents with a CPF are fine (A2) makes
option 1 unconditional.

---

## Open questions

- **A1.** When a Brazilian moves abroad and the bank converts the account to
  *conta de domiciliado no exterior*, does it stay in Open Finance Brasil's
  scope? Can consent be given in the bank's app from a foreign phone number or
  IP? This applies to every vendor and was not found in any source read for
  this pass.
- **A2.** Does Pluggy read "ser residente de um país onde o Serviço está
  disponível" [be resident in a country where the Service is available] as
  "resident in Brazil"? Is that enforced at sign-up, or only by the CPF check?
  This can only be answered by Pluggy, or by trying it.
- **A3.** Does the 5-connection limit still apply to the Passport flow? The
  current guide no longer states it; the pricing FAQ does.
- **A4.** Do Cumbuca's terms for the Open Finance Data MCP allow a non-assistant
  program to act as the MCP client? Which tools does it expose, with what
  arguments, and with how much history?
- **A5.** What does `tls_client_certificate_bound_access_tokens: true` on
  Cumbuca's MCP mean for a dynamically registered public client? Does it
  require an mTLS client certificate?
- **A6.** For how long does the Consent behind Cumbuca's MCP last, and does
  `offline_access` give a refresh token that survives between the reader's
  syncs?
- **A7.** Which aggregator does Banco MCP name in its connection flow, and does
  `openfinance_force_sync` actually refresh a Pluggy item on demand, against
  Pluggy's "cannot be updated manually"?
- **A8.** Do Celcoin, Klavi, Iniciador, Quanto or TecBan publish terms that
  admit an individual? Only homepages were read.
- **A9.** Does Belvo carry investments for XP and BTG? Its institutions page
  does not show this per institution.
- **A10.** On the Passport (personal-key) path, does the authorisation expire,
  and may the personal Client ID trigger an item update on demand? Today's
  guide documents both only for the older Dashboard path. This decides the fit
  with ADR-0017.
- **A11.** Does Pluggy hold ISO 27001, SOC 2 or a comparable certification?
  Does it publish a security or trust page? None was found (§ 13.5). Ask in the
  same email as A2.
- **A12.** What does the reported B3–Pluggy "parceria estratégica" [strategic
  partnership] cover (§ 13.3)? Does it give Pluggy, or Meu Pluggy, access to
  the B3 Área do Investidor data? The article was not read; only its headline
  was seen.
- **A13.** For each bank a reader would connect, does Meu Pluggy use the Open
  Finance connector or a credential (login) connector? Only the former keeps the
  bank password away from Pluggy (§ 13.5). This sharpens Q1 of the first report.

---

## 12. Pages that could not be read

| URL | Result |
|---|---|
| `belvo.com/pricing/` (trailing slash, via WebFetch) | 404; the URL without the slash worked with `curl` |
| `belvo.com/pt-br/precos/` | 404 |
| `dashboard.belvo.com/signup` | 404 |
| `meu.pluggy.ai/termos`, `meu.pluggy.ai/terms`, `www.pluggy.ai/termos-de-uso` | 404 |
| `support.plaid.com` article | 403 |
| `docs.prometeoapi.com` | password-protected |
| `prometeoapi.com` pricing and coverage pages | 404 |
| Tink market-coverage page | JS-only shell; the SDK reference was used instead |
| Yodlee coverage page | 404 |
| `docs.finerio.mx` | no response |
| Salt Edge `/api/v6/countries` | 400; the site's backend endpoint was used instead |
| `developers.bb.com.br` | 403 |
| `developers.c6bank.com.br` | 403 |
| `developer.itau.com.br`, `developers.bradesco.com.br`, `developers.btgpactual.com` | no response |
| `developers.inter.co/llms.txt` | 404 page |
| `www.quanto.com.br` | no response |
| `tecnospeed.com.br/en/plugbank/open-finance-api/` | 503, bot block |
| `mcpservers.org` Banco MCP listing | bot challenge; the GitHub repository was read instead |
| `lunchflow.app/docs/docs/...` (HTML) | 404 after redirect; the `.md` routes worked |

---

## 13. Follow-up, same day: further leads, direct access, B3, scope and trust

These were questions that came after the main pass. The sources are thinner here
than in §§ 2–9. Most are vendor blogs and news, and each is labelled.

### 13.1 Further leads for a private individual

| Lead | What it is | Individual / price | Route | Label |
|---|---|---|---|---|
| **Open Finance MCP** (Nortcash, operated by KOMPRA.APP APOIO ADMINISTRATIVO LTDA) | "Um conector para a sua plataforma, uma API e um MCP" [a connector for your platform, an API and an MCP]. Read-only balances, statements, cards; investments and loans "quando o banco entrega" [when the bank provides them] | "Funciona para pessoa física? Sim" [does it work for individuals? Yes]. R$ 49/month per CPF for 1–5, after a 15-day trial; "Um CPF conta como um CNPJ" [one CPF counts as one CNPJ] | "A conexão com os bancos é feita por uma instituição parceira, a Pluggy" [the connection with the banks is made by a partner institution, Pluggy]. Refresh "Uma vez por dia" [once a day], no webhook. Inter is read with an integration credential, not Open Finance. Data stored in the United States | VENDOR CLAIM |
| **Pierre MCP** (Pierre Finance) | An MCP protocol connecting AI assistants to the user's Open Finance data, "pensado para pessoas, não só empresas" [designed for people, not only companies] | No price, terms or developer docs found | Aggregator not named; framed for AI assistants only | SECONDARY (one press article) |
| **TecnoSpeed PlugBank** | Open Finance statement API, 47 banks | Price on request; "Pessoa física e MEI conectando as próprias contas não são o público" [individuals and MEIs connecting their own accounts are not the audience] | Open Finance | SECONDARY (Securo's survey; TecnoSpeed's page blocked bots, § 12) |
| **Securo** | A self-hosted, open-source personal-finance app | — | Reads Brazilian banks through Meu Pluggy; its own survey reaches the same conclusion as this one | SECONDARY (its blog) |
| **SimpleFIN Bridge** | Cheap personal aggregator | US$ 1.50/month | "We currently only support US and Canadian banks" | SECONDARY (quoted by Securo) |
| Unnamed "MCPs gratuitos" | "Para pessoa física existem MCPs gratuitos com limites, como uma conta por vez" [for individuals there are free MCPs with limits, such as one account at a time] | Free | Matches Cumbuca's tool (§ 3); nothing new found | SECONDARY (Nortcash blog) |

Two of the three Nortcash-authored pages rank Nortcash first, and Securo writes a
competing app. Read their comparisons as interested parties. One conflict between
them: Securo quotes Belvo's Launch plan at R$ 1.500/month, while Nortcash says
Belvo "não publica" [does not publish] a price. § 4's VERIFIED USD 1,000/month
figure stands.

**Conclusion: no new free, Enable-Banking-shaped path.** Open Finance MCP is
Pluggy behind a paid wrapper. It would most likely carry Pluggy's residence
clause (§ 2, by the same reasoning as Lunch Flow, UNCLEAR for this reseller).
Its once-a-day refresh is no better than Meu Pluggy's.

### 13.2 Connecting to Open Finance Brasil directly

Not possible for an individual. The first report sets this out
(`brazil-open-finance-b3-research.md` §§ 1.1, 1.2, 1.4, VERIFIED from
Resolução Conjunta nº 1/2020): only a BCB-authorised institution may be a
*receptora de dados* [data receiver]. Becoming one means all of the following:

- BCB authorisation, for example as an IP or ITP, held by a company;
- registration in the participants directory;
- ICP-Brasil certificates for mTLS and signing;
- the FAPI-BR security profile and conformance certification.

The RC 21/2026 partnership model still needs a contract with an authorised
*instituição integradora* [integrating institution], with consent given in that
institution's environment. That is the shape Meu Pluggy and Cumbuca already
have.

The Open Finance APIs that anyone may call return open data only: products,
tariffs and channels. They return no customer data (SECONDARY, Nortcash).

The European contrast matters for the ADR: Enable Banking is itself the
licensed AISP, and its free personal mode is a commercial choice that sits on
top of its licence. In Brazil, Meu Pluggy is the same kind of choice. Going
through it is not a workaround.

### 13.3 Pluggy and B3

- **No B3 connector is documented.** The first report's § 5.6 says Pluggy's
  coverage tables carry none, and its investment docs mention a "CEI B3
  Connector" once, on a single field. UNCLEAR.
- **B3-custodied assets arrive through the brokers.** Brokers report their
  clients' positions over Open Finance Phase 4. Pluggy's table shows STOCK,
  BDR, REAL_ESTATE_FUND, ETF, fixed income, TREASURY and funds received from
  Nubank, XP, Rico, Clear, BTG Investimentos, Íon and Inter. VERIFIED, first
  report § 3.7.
- **What that route lacks, compared with B3 itself:**
  - trades beyond 12 months;
  - corporate events (desdobramento [split], grupamento [reverse split],
    bonificação [bonus share issue]), which have no enum value in the Open
    Finance spec;
  - one consolidated view across brokers. Each broker also costs one of the
    five connections.
- **A B3–Pluggy partnership has been reported.** Finsiders runs the headline
  "Open Finance: B3 fecha parceria estratégica com a fintech Pluggy" [Open
  Finance: B3 signs a strategic partnership with the fintech Pluggy]. Only the
  headline was seen, in search results. What it covers is unknown (A12).
  SECONDARY.

So the first report's plan stands. Meu Pluggy provides current positions and
twelve months of trades. The B3 Área do Investidor export provides full history
from 11/2019.

### 13.4 Scope of access: read-only

- **Meu Pluggy reads only.** Its guide lists balances, transactions,
  investments and identity data per connection (VERIFIED, first report § 3.1).
  A free application can create items only on the MeuPluggy and Sandbox
  connectors.
- **Pluggy also sells payments, as a separate paid product.** A "Pagamentos"
  plan from R$ 500/month is cited by Nortcash (SECONDARY). News reports that
  the BCB authorised Pluggy as an IP in the *iniciador de transação de
  pagamento* [payment initiator] modality in June 2024 (SECONDARY, Finsiders
  and LatAm Fintech). Whether its directory entry now also carries `PAGTO` was
  not rechecked; the 2026-12-13 read recorded `DADOS`.
- **A data consent is not a payment consent.** Open Finance treats data
  sharing and payment initiation as separate consents. A data consent therefore
  cannot initiate a payment. This rests on the consents spec's structure and
  was not quoted for this pass, so it is UNCLEAR as a citation.
- **Khipu's port needs no more than read access.** The ADR-0016 Aggregator
  port is read-only, and `fetch` writes nothing.

### 13.5 Trust: what is known and what is not

| Question | Finding | Label |
|---|---|---|
| Regulated? | Legal name PLUGGY BRASIL INSTITUIÇÃO DE PAGAMENTO LTDA (CNPJ in the first report). Active `DADOS` role in the participants directory | VERIFIED (first report § 3.2) |
| BCB authorisation | Authorised as an IP, modality ITP, in June 2024 | SECONDARY (Finsiders, LatAm Fintech) |
| Security regulation | Resolução BCB 85/2021 applies to authorised IPs. It requires a cybersecurity policy and an incident-response plan, among other things | SECONDARY (search summary; the resolution was not read) |
| Security certifications (ISO 27001, SOC 2) | None found. This is an absence of evidence, not evidence of absence | UNCLEAR (A11) |
| Reported incidents | No report of a leak or incident at Pluggy was found. The BCB's Pix-key incident notices that surfaced name other institutions | UNCLEAR (a search returning nothing) |
| Credential connectors | Pluggy's privacy policy says it handles account login credentials. For a bank read that way, Pluggy holds the password, a larger exposure than a revocable Open Finance consent | SECONDARY (search summary of the policy PDF; the PDF was not re-read) |
| Data retention | Pluggy syncs every 24 h and keeps the data, so a copy lives with Pluggy as well as with the bank | VERIFIED (first report § 3.4) |
| Personal-use terms | No separate Meu Pluggy terms were found; the general terms apply | VERIFIED as an absence (§ 12) |

To keep the exposure small:

1. Connect only banks served by an Open Finance connector (A13).
2. Revoke consent at the bank for an account no longer used.
3. Accept that Khipu's own store of the client secret (AES-256-GCM, key beside
   the database) protects against a stray copy, not against someone who
   already has the machine.

---

## Sources (all fetched 2026-12-21)

**Pluggy**

- Terms PDF: https://www.pluggy.ai/docs/termos-e-condicoes-de-uso.pdf
- Personal-use guide: https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use.md
- Meu Pluggy API guide: https://meu.pluggy.ai/api-guide
- Pricing: https://www.pluggy.ai/precos

**Cumbuca**

- https://www.cumbuca.com/llms.txt
- https://www.cumbuca.com/ferramentas/open-finance-data-mcp (and `.md`)
- https://cumbuca.com/en/launchweek/of-data-mcp/
- https://www.cumbuca.com/termos-de-uso (`.md`)
- https://mcp.cumbuca.com/.well-known/oauth-protected-resource
- https://idc.cumbuca.com/realms/cumbuca-mcp/.well-known/oauth-authorization-server

**Belvo**

- https://belvo.com/terms
- https://belvo.com/pricing
- https://developers.belvo.com/products/aggregation_brazil/prerequisites-get-started-in-10-minutes.md
- https://developers.belvo.com/products/aggregation_brazil/aggregation-brazil-introduction.md
- https://developers.belvo.com/products/aggregation_brazil/aggregation-brazil-data-retrieval-limits.md
- https://developers.belvo.com/products/aggregation_brazil/aggregation-brazil-institutions.md

**Polp**

- https://www.polp.com.br/
- https://www.polp.com.br/llms.txt
- https://polp.com.br/termos

**Other Brazilian vendors (homepages)**

- https://www.celcoin.com.br/
- https://www.klavi.ai/
- https://www.iniciador.com.br/
- https://www.tecban.com.br/

**Global aggregators**

- Plaid OpenAPI: https://raw.githubusercontent.com/plaid/plaid-openapi/master/2020-09-14.yml
- Tink: https://docs.tink.com/llms.txt and https://docs.tink.com/resources/account-check/account-check-sdk-reference.md
- Salt Edge: https://www.saltedge.com/products/account_information/coverage, https://www.saltedge.com/backend/v1/countries and https://www.saltedge.com/backend/v1/providers?country_code=BR
- Fintoc: https://docs.fintoc.com/_llms/v2026-02-01/en/guides.txt
- Finerio Connect: https://finerioconnect.com/
- Syncfy: https://www.syncfy.com/
- Prometeo: https://prometeoapi.com/
- SnapTrade: https://api.snaptrade.com/api/v1/brokerages
- MX: https://www.mx.com/ (llms.txt)

**Banks**

- https://developers.inter.co/
- https://blog.inter.co/api-para-empresas/
- https://developer.santander.com.br/

**Resellers and open source**

- Banco MCP: https://github.com/douglac/banco-mcp (README, `docs/precos.md`, `docs/autenticacao.md`, `docs/privacidade-lgpd.md`)
- Lunch Flow: https://docs.lunchflow.app/llms.txt, https://www.lunchflow.app/
- Lunch Flow docs (`.md`): https://lunchflow.app/docs/guides/connections/regions/brazil.md, `…/guides/account/pricing.md`, `…/guides/configuration/manual-sync.md`, `…/guides/legal/terms.md`, `…/guides/connections/bank-coverage.md`
- Actual Budget: https://github.com/actualbudget/actual (`packages/sync-server/src/app-pluggyai/`, `packages/docs/docs/advanced/bank-sync/pluggyai.md`)
- Firefly III data importer: https://github.com/firefly-iii/data-importer (`app/Services`)

**Follow-up (§ 13)**

- Open Finance MCP: https://www.openfinancemcp.ai/ and https://www.openfinancemcp.ai/blog/quanto-custa-api-open-finance
- Nortcash: https://www.nortcash.com.br/blog/api-open-finance
- Securo: https://blog.usesecuro.com/alternativas-ao-pluggy-conectar-bancos
- Pierre MCP: https://www.letsmoney.com.br/destaque/pierre-mcp-alexa-financas/
- Pluggy ITP licence: https://finsidersbrasil.com.br/economia-open/pluggy-recebe-licenca-de-iniciador-de-pagamento/ and https://www.latamfintech.co/articles/plataforma-de-open-banking-pluggy-recibe-la-licencia-de-iniciador-de-pagos-en-brasil
- B3–Pluggy partnership (headline only): https://finsidersbrasil.com.br/noticias-sobre-fintechs/open-finance-b3-fecha-parceria-estrategica-com-a-fintech-pluggy
- Pluggy privacy policy (search summary only): https://www.pluggy.ai/docs/politica-de-privacidade.pdf
- Personal Meu Pluggy guide (community): https://github.com/fellipefbarros/open-finance-pessoal

**Secondary**

- TabNews thread on Banco MCP and Pluggy: https://tabnews.com.br/GuilhermeVieira/resolvi-o-problema-do-open-finance-caro-que-postei-aqui-achei-uma-alternativa-e-ja-esta-em-producao
- TechCrunch (2024) on Prometeo's markets, cited from search results only
