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

## Crypto (Anlage SO)

- A private sale within one year of acquisition is taxable (§23 Abs. 1 Nr. 2 EStG); the
  year's total is tax-free if under €1,000 (a Freigrenze, not an allowance: at €1,000
  the whole gain is taxed).
- Staking and lending income: §22 Nr. 3, Freigrenze under €256; does not extend the
  holding period.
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

## Peers

Crypto tax tools (Koinly, CoinTracking, Blockpit) sell an annual report per form, typed
in by hand. Parqet shows taxes paid as "orientation". Portfolio Performance has no tax
report, and its forum is full of people deriving KAP-INV and Vorabpauschale by hand for
foreign brokers. No German peer does year-end nudges well. Wealthfront and Betterment
act in the account (tax-loss harvesting), which Khipu does not.

---

Generated with Claude AI — please review before distribution.
