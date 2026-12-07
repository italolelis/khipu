# Germany: what a Tax pack can prepare (research, December 2026)

Gathered for the Tax pack spec (ADR-0036) before any code. Statute text was read on
gesetze-im-internet.de; other sources are named. Anything marked **UNVERIFIED** was
not confirmed against a primary source and must be before code relies on it. Forms
and line numbers change yearly: check every line against that year's official form
and its Anleitung.

## Filing tools and integration paths

- **No consumer tool imports a third-party file for Anlage V or KAP.** Taxfix has no
  public API, no file import and no bank or broker connection; its partner programme
  is referral vouchers. It imports ELSTER's pre-filled data (VaSt) and reads uploaded
  wage certificates. WISO imports crypto CSVs from CoinTracking and Blockpit (short-term
  gains only) and nothing else of this kind. Mein ELSTER takes no form data.
- **Submitting to ELSTER** needs the ERiC library, licensed only to registered software
  vendors with a vendor ID. Not available to a self-hosted app.
- **Advisors** work from uploaded documents (DATEV Meine Steuern) plus a summary per
  property; DATEV's bookkeeping CSV is not used for a private Anlage V.
- **VaSt** carries wage, pension, insurance, Riester/Rürup and the amounts exempted
  under each Freistellungsauftrag (§45d EStG). It carries no Tax certificate figures,
  no rental figures and nothing from foreign brokers.
- **Taxfix's limits** (from its own pages): Anlage V for long-term residential letting
  only; no foreign property (Spain excepted), no holiday lets, no below-market letting.
  KAP-INV support is UNVERIFIED.

## Deadlines and the duty to file

- Without an advisor: 7 months after the year (§149 Abs. 2 AO). For 2026 that is
  31.07.2027, a Saturday, so Monday 02.08.2027 (§108 Abs. 3 AO).
- With an advisor: end of February of the second following year (§149 Abs. 3 AO),
  29.02.2028 for 2026.
- An employee must file when income not taxed through payroll exceeds €410 (§46 Abs. 2
  Nr. 1 EStG), and spouses on tax classes III/V must file (§46 Abs. 2 Nr. 3a, UNVERIFIED).
- Capital income with no German withholding must be declared (§32d Abs. 3 EStG).

## Capital income (Anlage KAP, KAP-INV)

- **Disposal order:** FIFO for fungible securities in collective custody (§20 Abs. 4
  Satz 7 EStG), which banks apply per depot.
- **Currency:** proceeds converted at the sale date, cost at the acquisition date
  (§20 Abs. 4 Satz 1). The currency gain is part of the capital gain.
- **Loss pots:** share-sale losses offset only share-sale gains (§20 Abs. 6 Satz 4;
  constitutionality pending, BVerfG 2 BvL 3/21). The €20,000 cap on derivative losses
  was repealed by JStG 2024 for all open cases.
- **Cross-bank losses** need a Verlustbescheinigung requested by 15 December
  (§43a Abs. 3 Satz 5).
- **Sparer-Pauschbetrag:** €1,000, €2,000 for a jointly assessed couple (§20 Abs. 9).
- **Foreign tax at source:** credited up to 25% per item (§32d Abs. 5), in practice the
  treaty rate (usually 15%); any excess is reclaimed abroad.
- **Bank certificates** follow "Muster I" (§45a; BMF 16.05.2025, BStBl I 2025, 1388).
- **No wash-sale rule:** selling and rebuying is not abuse (BFH VIII R 32/16,
  VIII R 9/17).

### Investment funds (InvStG 2018)

- **Teilfreistellung** (§20 InvStG): equity fund 30%, mixed 15%, real estate 60%,
  foreign real estate 80%.
- **Vorabpauschale** (§18 InvStG): opening redemption price × 70% × Basiszins, less the
  year's distributions, capped at the year's price gain plus distributions; reduced by
  1/12 per full month before the month of purchase; deemed received on the first
  working day of the FOLLOWING year. It reduces the gain on a later sale (§19 Abs. 1
  Satz 3), so it is recorded per lot.
- **Basiszins:** 2.53% for 2025; 3.20% for 2026 (BMF 13.01.2026), whose Vorabpauschale
  is deemed received 04.01.2027. 2027's is published in January 2027.

### Settled while building KAP and KAP-INV (#47, December 2026)

- **Basiszins by year**, each from the BMF letter or the official Anleitung zur Anlage
  KAP-INV of the following year (formulare-bfinv.de, form 035004_YY): 2018 0.87%
  (BMF 04.01.2018); 2019 0.52% (BMF 09.01.2019, BStBl I S. 58); 2020 0.07% (BMF
  29.01.2020, BStBl I S. 218); 2021 -0.45% (BMF 06.01.2021, BStBl I S. 56; the date is
  confirmed, the figure is from secondary sources only, UNVERIFIED); 2022 -0.05% (BMF
  07.01.2022); 2023 2.55% (BMF 04.01.2023, BStBl I S. 178); 2024 2.29% (BMF 05.01.2024,
  BStBl I S. 154); 2025 2.53% (BMF 10.01.2025). A NEGATIVE BASISZINS MEANS NO
  VORABPAUSCHALE: the 2022 letter, "Aufgrund des negativen Basiszins wird keine
  Vorabpauschale für 2022 erhoben", and the Anleitungen for 2022 and 2023. So 2021's
  exact figure changes nothing.
- **The start price** is the first redemption price of the year ("erster
  Rücknahmepreis"); a foreign-currency price converts at the ECB rate of its own date
  (BMF 21.05.2019 Rz. 18.6), and rounding comes after multiplying by the units
  (Rz. 18.4).
- **Anlage KAP 2024 and 2025** (034024_24 and _25 with their Anleitungen): Z.19
  "Ausländische Kapitalerträge" (2024: "ohne Beträge laut den Zeilen 24, 25, 26a und
  52"; 2025: "ohne Beträge laut den Zeilen 26a und 52"), Z.20 share gains contained in
  18/19, Z.22 losses other than on shares, Z.23 share losses, Z.41 "Anrechenbare noch
  nicht angerechnete ausländische Steuern". Foreign tax on fund distributions also goes
  in Z.41. Z.18 is for domestic income no German paying agent touched, the Anleitung's
  example being a private loan; "Zu den ausländischen Erträgen in Zeile 19 gehören
  insbesondere Erträge bei ausländischen Kreditinstituten", so income at a foreign
  broker is Zeile 19's. Amounts are whole euros on both forms.
- **Anlage KAP-INV 2024 and 2025** (identical numbering): Z.4-8 distributions, Z.9-13
  Vorabpauschalen, Z.14/17/20/23/26 sale gains and losses, each by equity, mixed, real
  estate, foreign real estate and other funds, "vor Teilfreistellung und einschließlich
  des ausländischen Steuerabzugs". Z.15/16, 18/19, 21/22, 24/25 are the pre-2018 old
  units (§56 InvStG), which Khipu does not prepare and refuses by name. 2026's forms are
  not published, so no 2026 numbers are declared.
- **Trading 212 API dividends carry no tax.** The v0 spec
  (docs.trading212.com/_bundle/api.json) gives `amount`, `amountInEuro`,
  `grossAmountPerShare`, `quantity` and no withholding field; it does not say `amount`
  is net, and the help centre says tax is withheld before the credit. Settled as NET:
  no tax row is written, and every line needing the gross or the foreign tax is
  withheld naming the account. Deriving the tax as quantity x gross per share less
  `amount` would be Khipu's arithmetic presented as the Source's fact.
- **Trading 212 became a German paying agent on 5 January 2026**, for German tax
  residents of Trading 212 EU, with a tax certificate the following year; it did not
  withhold on stocks and ETFs for 2025 ("For 2025, Trading 212 did not act as a German
  withholding agent for stock and ETF trades", helpcentre.trading212.com articles
  25976246710813 and 24308101760029). The adapter declares that date.
- **DEGIRO withholds no German tax** and issues no German tax certificate ("Als
  niederländischer Broker zahlen wir keine Kapitalertragssteuer",
  degiro.de/helpdesk/steuer/kann-degiro-eine-steuerbescheinigung-ausstellen; the page
  carries no date). Its export itemises each withholding beside the dividend.
- **What Trade Republic's tax lump contains is NOT SETTLED from Trade Republic.** Its
  support pages now need a login. The only evidence is secondary (Portfolio
  Performance's TradeRepublicCSVExtractor fixtures: the payment is gross and the tax
  is one figure, about 37% on a Norwegian dividend, so it includes the foreign
  withholding): UNVERIFIED. Khipu therefore never splits the lump; a lump at a Source
  that does not deduct withholds the foreign-tax line, and at one that does it
  withholds Zeilen 37 to 39 (below).

### Settled in the review of the Tax pack (December 2026)

- **Anlage KAP 2025, domestic income** (2025AnlKAP051NET to 053NET, October 2025, read
  from a steuern.de copy with pdftotext): heading "Kapitalerträge, die dem inländischen
  Steuerabzug unterlegen haben", Z.7 "Kapitalerträge", Z.8 "In Zeile 7 enthaltene
  Gewinne aus Aktienveräußerungen", Z.9 Stillhalterprämien and Termingeschäfte, Z.10
  Alt-Anteile §56 Abs. 6 InvStG, Z.11 Ersatzbemessungsgrundlage, Z.12 "Nicht
  ausgeglichene Verluste ohne Verluste aus der Veräußerung von Aktien", Z.13 the same
  for shares, Z.14 Termingeschäfte losses, Z.15 bad-debt losses, Z.16/17 the allowance
  used. Z.37 "Kapitalertragsteuer", Z.38 "Solidaritätszuschlag", Z.39 "Kirchensteuer
  zur Kapitalertragsteuer" under "Steuerabzugsbeträge zu Erträgen in den Zeilen 7 bis 23
  und zu Investmenterträgen laut Anlage KAP-INV". Z.4 and Z.5 are the requests
  (Günstigerprüfung, review of the tax withheld), Z.6 church tax not withheld. Z.7,
  Z.8 and Z.37 to 39 are certificate lines: the reader copies them from the bank's
  certificate and Khipu's sum checks them; 2024's numbering for these was not read.
- **What the certificate's Zeile 7 is** (BMF 16.05.2025, IV C 1 - S 2401/00008/014/051,
  "Ausstellung von Steuerbescheinigungen", read from bundesfinanzministerium.de): Rn. 26
  "die Höhe der Kapitalerträge nach Verlustverrechnung und vor Berücksichtigung des
  Sparer-Pauschbetrags (nur positiver Saldo)"; a negative balance appears only in the
  loss lines, and only when a loss certificate is asked for. Rn. 29: investment income
  (distributions, Vorabpauschalen, sale gains) is in it, after the partial exemption of
  §20 InvStG only ("Nur diese Teile ... auszuweisen"). Rn. 34: other losses offset any
  capital income, share losses only share gains. The letter's own numbering already
  moves Z.12 to Z.11 from 2026 ("bis einschließlich VZ 2025 in Zeile 12").
- **The bank carries an unused loss forward** (§43a Abs. 3 Satz 3 EStG, gesetze-im-
  internet.de: "Der nicht ausgeglichene Verlust ist auf das nächste Kalenderjahr zu
  übertragen"), unless a certificate is asked for by 15 December (Satz 4 and 5), in
  which case the carry-forward lapses. Khipu does not know whether one was asked for,
  so Zeile 7 applies the statute's default and says what a certificate would change.
- **Partial exemption** (§20 InvStG, gesetze-im-internet.de): equity funds 30% (Abs. 1
  Satz 1), mixed funds half of that (Abs. 2), real estate funds 60% (Abs. 3 Satz 1),
  foreign real estate funds 80% (Abs. 3 Satz 2).
- **Whole euros, rounded in the filer's favour.** The Anleitung zur
  Einkommensteuererklärung 2025 (ESt 1 A, September 2025), "So füllen Sie die Vordrucke
  aus": "Tragen Sie bitte alle Beträge in Euro ein. Cent-Beträge runden Sie zu Ihren
  Gunsten auf volle Euro-Beträge auf oder ab, es sei denn, die Vordrucke sehen
  ausdrücklich die Eintragung von Cent-Beträgen vor." Which fields take cents is read
  off the 2025 forms themselves (a field printed ",–" is whole euros, one headed "EUR Ct"
  takes cents): Anlage KAP Z.7 to 23 whole euros, Z.37 to 45 cents; Anlage KAP-INV
  whole euros; Anlage V Z.33, 36, 46, 49, 55 and the cost lines whole euros; Anlage SO
  Z.15 to 20 and 48 to 58 whole euros (buhl.de "alle-formulare-2025" copy). So an income
  rounds down and a cost or a loss rounds up; the workings keep the cents.

## Crypto (Anlage SO)

- A private sale within one year of acquisition is taxable (§23 Abs. 1 Nr. 2 EStG); the
  year's total is tax-free if under €1,000 (a Freigrenze, not an allowance: at €1,000
  the whole gain is taxed).
- Staking and lending income: §22 Nr. 3, Freigrenze under €256; does not extend the
  holding period. **Settled in the review of #49 (December 2026):** §22 Nr. 3 Satz 2 EStG
  reads "weniger als 256 Euro im Kalenderjahr" on gesetze-im-internet.de (no version
  date; the years the figure has stood were not read, so 2024 onward only). The official
  Anlage SO 2025 (buhl.de copy, pdftotext) asks in Zeile 14 whether there was income from
  "Mining, Forging, (passivem) Staking, Lending und / oder der Teilnahme an Airdrops oder
  ähnlichen Vorgängen" (1 = Ja), takes "Einnahmen im Zusammenhang mit Kryptowerten" in
  Zeile 15, totals Zeilen 15 to 17 in Zeile 18, Werbungskosten in 19 and Einkünfte in 20,
  all whole euros. Built as one line, Zeile 15, from every Reward at its value on arrival.
- **Settled in #49 (6 December 2026).** The official Anlage SO 2025 (form 2025AnlSO131NET,
  September 2025, buhl.de copy, pdftotext) has a Kryptowerte block in Zeilen 45 to 51, repeated
  per sale (46 Bezeichnung, 47 dates, 48 Veräußerungspreis, 49 Anschaffungskosten, 50
  Werbungskosten, 51 Gewinn/Verlust), and Zeile 58 totals the sales (Zeilen 51 and 57); 59 is
  further sales "laut gesonderter Aufstellung". Staking and lending income is Zeilen 14 to 20.
  §23 Abs. 3 Satz 5 EStG reads "weniger als 1 000 Euro" on gesetze-im-internet.de; the year it
  started applying (§52 Abs. 31) and the earlier figure were NOT read, so only 2024 onward
  declares a Freigrenze. 2024's SO line numbers are not read and are not declared.
- BMF 06.03.2025 (replacing 10.05.2022): FIFO per wallet as a simplification; market
  value at the moment of each transaction; full records of every disposal; extended
  duty to cooperate for foreign and decentralised platforms; binding from 2025.
- DAC8 via KStTG: exchanges report 2026 proceeds to the BZSt by 31.07.2027. No cost
  basis and no gains are reported, so the taxpayer proves the gain.

## Property (Anlage V)

- **Depreciation** (§7 EStG): straight-line 3% for buildings completed after 2022, 2%
  for 1925 to 2022, 2.5% before 1925; reduced by 1/12 per full month before acquisition
  in the first year. Declining-balance 5% (§7 Abs. 5a) for EU/EEA residential buildings
  with construction started, or purchase contracted, between 01.10.2023 and 30.09.2029
  (a purchase must complete by the end of the completion year).
- **Special depreciation §7b:** 5% a year for four years; EH40 with QNG; construction
  cost up to €5,200/m², basis capped at €4,000/m²; 10 years of letting.
  **SETTLED in #48, see "Settled while building Anlage V" below:** a private landlord
  can claim it. The secondary source's business-income limit was a misreading of
  Abs. 5 Satz 2, which limits the de minimis proof and not the allowance. The
  letting period is NOT settled (a fetch read nine years, this note says ten).
- **Land and building split:** only the building depreciates. The BMF calculator is not
  binding (BFH IX R 26/19). A statutory rule (§6f EStG, JStG 2026) passed the
  Bundestag 12.11.2026 and awaits the Bundesrat (18.12.2026); per the draft it applies
  to contracts signed after promulgation.
- **Capitalised vs deductible purchase costs:** transfer tax, purchase notary, ownership
  registration and broker are capitalised; notary and registry for the land charge,
  commitment interest and a market-normal disagio are deductible financing costs.
  Interest is deductible, principal is not.
- **Costs before the first letting** are deductible with provable intent to let
  (BFH IX R 47/99).
- **Renovation within three years** above 15% of the building cost, net of VAT, is
  capitalised (§6 Abs. 1 Nr. 1a), which reopens earlier years. Larger maintenance can
  be spread over 2 to 5 years (§82b EStDV).
- **Hausgeld** is deductible except the reserve share, which counts only when spent
  (BFH IX R 19/24).
- **Payment timing:** expenses count in the year paid (§11 Abs. 2), with the 10-day rule
  for recurring payments around the year end.
- **Sale within 10 years** of the contract is taxable (§23 Abs. 1 Nr. 1), unless
  owner-occupied as the statute defines; depreciation taken raises the gain. This
  applies to a resident's property anywhere.
- **Abroad:** losses from letting property in a third state offset only positive rental
  income from the same state (§2a Abs. 1 Satz 1 Nr. 6 Buchst. a, read in #48; the
  earlier "Nr. 6a" was wrong). A treaty may give the property's country the right to
  tax; Germany and Brazil have had none since 2006. Which form carries foreign rental
  figures is settled below, in part.
- **Owner-occupied:** §35a credits of 20% on household services (up to €4,000) and on
  tradesman labour (up to €1,200), paid by transfer. A proposed cut to 15% for tradesman
  labour from 2027 is in the Bundestag.

### Settled while building Anlage V (#48, December 2026)

Read on gesetze-im-internet.de on 6 December 2026 (the fetch carries no "Stand"
date, so the statute version is not recorded) and from a copy of the official
Anlage V (2025) (BFV form 080, as hosted by buhl.de, extracted with pdftotext).

- **§7b availability: settled, open to a private landlord.** Abs. 1 covers new
  flats in an EU member state (not the whole EEA). Abs. 5 Satz 1 requires the
  de minimis conditions of Regulation (EU) 2023/2831; Satz 2 applies that
  requirement to applications after 31.12.2022 and before 1.10.2029 only for
  taxpayers with income under §§ 13, 15 and 18, so §21 rental income is not caught.
  Windows: permit after 31.8.2018 and before 1.1.2022, or after 31.12.2022 and
  before 1.10.2029; five percent in the year of acquisition and the three after it.
  Khipu holds none of the conditions' facts (permit date, EH40 with QNG, cost per
  m²), so the line is WITHHELD with what would fill it and never computed.
  **Still open:** the minimum letting period (nine or ten years) and the 2025 line
  36 wording against that year's Anleitung.
- **§7 Abs. 5a declining balance: settled.** 5% of the book value, only as an
  alternative to the 3% band (Abs. 4 Nr. 2 Buchst. a), for residential buildings in
  the EU or EEA, construction begun or a purchase contract concluded after 30.9.2023
  and before 1.10.2029, a bought building acquired by the end of its year of
  completion. Khipu records the purchase contract and no permit date, so only the
  purchase path is offered.
- **§7 Abs. 1 Satz 4:** the year of acquisition loses one twelfth per FULL month
  before the month of acquisition, so the acquisition month counts whole. The
  month-of-sale rule is not read; the pack withholds depreciation in a sale year.
- **§2a third-state letting losses: settled for what Khipu states.** Read again in
  the review of #48: Abs. 1 Satz 1 Nr. 6 Buchst. a covers letting of immovable
  property "in einem Drittstaat"; the loss meets only positive income of the same
  kind from the same state, and the rest reduces that state's income of the same
  kind in later years (Satz 3, limited by Satz 4). A third state is outside the EU
  (Abs. 2a Satz 1 Nr. 1); EEA states count as inside only under the
  information-exchange condition of Abs. 2a Satz 2, which Khipu does not test.
  Khipu states no rent and so no loss; each third-state property's Anlage V names
  which other lettings a loss may meet (`lossSetOff` in `germany-property.ts`).
- **Which form carries foreign rental income: settled in part.** The official
  Anlage V (2025) heads its income section "Bei ausländischen Einkünften:
  Anlage AUS beachten". Per secondary guides (haufe, steuertipps, smartsteuer):
  income taxable in Germany goes on the form of its kind (Anlage V) and Anlage AUS
  carries the foreign tax credit (§34c) and treaty-exempt income under the
  Progressionsvorbehalt (§32b), which then appears on Anlage AUS only. Which of the
  two applies is the treaty's, which Khipu does not model, so the pack prepares the
  Anlage V figures for a property abroad, says so with the treaty notice, and does
  NOT prepare Anlage AUS (its 2025 line numbers were not confirmed: two sources
  disagreed).
- **2025 Anlage V line numbers used** (direct allocation columns): AfA 33, §7b 36,
  Schuldzinsen 46, Geldbeschaffungskosten 49, Erhaltungsaufwendungen 55, umgelegte
  Kosten (Grundsteuer) 73, nicht umgelegte Kosten 76. Other years are not declared.
- **Not modelled:** the apportioned ("verhältnismäßige") columns, Anlage V-FeWo,
  holiday and below-market lettings, the 15% renovation test (a workings caveat
  only), and the land and building split rule of §6f EStG pending the Bundesrat.

## Year-end (December)

- 15 Dec: Verlustbescheinigung requests.
- Freistellungsaufträge for next year, domestic banks only.
- Crypto lots crossing their one-year mark.
- 31 Dec: Rürup contributions (2026 cap €30,826 single / €61,652 joint) and any
  deductible cost meant to count this year.
- 31 Dec: a fund held, sold or paying out this year with no confirmed Tax
  classification. Not a statutory deadline: KAP-INV splits every figure by fund
  type (§2 Abs. 6-9, §20 InvStG), so the date is the one on which the year's pack
  starts withholding that fund's lines. Built in `germany/year-end.ts` at low severity.

## Peers

Crypto tax tools (Koinly, CoinTracking, Blockpit) sell an annual report per form, typed
in by hand. Parqet shows taxes paid as "orientation". Portfolio Performance has no tax
report, and its forum is full of people deriving KAP-INV and Vorabpauschale by hand for
foreign brokers. No German peer does year-end nudges well. Wealthfront and Betterment
act in the account (tax-loss harvesting), which Khipu does not.

---

Generated with Claude AI — please review before distribution.
