# 37. Work expenses are proposed by a model from a code-owned prompt, and computed by the pack

Date: 2026-12-08

Status: Superseded by [ADR-0043](0043-khipu-calls-no-model-and-the-mcp-server-is-the-ai-interface.md) (Khipu calls no model) and [ADR-0044](0044-core-is-the-money-record-and-tax-goals-and-insurance-leave-it.md)
(Tax leaves core). Previously: Accepted. Settled in a grilling session over #53, before any code.

## Context

An employee in Germany may declare things bought for their job (Arbeitsmittel)
on Anlage N. Khipu already holds the purchases: they are the reader's
Transactions. What it lacks is the judgement of which ones were for work, and
the arithmetic that turns a purchase into the figure for each Tax year, which
for an expensive item spans several years.

Three earlier decisions bound the answer. ADR-0031: a model never assigns a
figure-moving fact directly. ADR-0036: a Tax pack states Form inputs, never a
liability or a saving. AGENTS.md: arithmetic is never done by a model.

## Decision

**A model proposes; the reader confirms; the pack computes.**

- A **Work expense** is a Transaction the reader confirmed they spent for their
  job, with its work share and item kind. Only confirmation makes one. A model's
  proposal names a Transaction, a Form line, an item kind from a closed list the
  pack declares, and a one-sentence basis, and it is never a figure. A rejected
  proposal is remembered and never offered again. A Transaction a Property has
  claimed is never proposed, and a Transaction cannot be both.
- **The German pack computes every figure**: the threshold test for low-value
  items on the net amount (the VAT rate in force on the purchase date), the
  deduction on the gross amount an employee actually paid, the work share, and
  multi-year depreciation for items above the threshold. The useful life comes
  from the item kind via the pack's table, and the reader may override it. Each
  later Tax year shows its own slice.
- **The prompt is owned by the code, not the reader.** The pack declares a
  template, an expert framing about classifying purchases, never about money
  coming back, with named variables filled from facts: country, Tax year,
  currency, threshold, the item kinds and Form lines, and the reader's
  occupation. The reader influences proposals only through those facts. No
  free text from the reader is placed among the instructions.
- **Occupation is an About-you fact** (Settings, beside residence), not a
  setting edited on the one page that reads it as ADR-0033 would otherwise
  suggest: it is a fact about the person. The first proposal run for a Tax year
  prefills it and asks the reader to confirm it for that year, or to state that
  year's own value. The confirmed value is stored on the Tax year, kept in the
  Filed snapshot, and never changed by a later profile edit.
- **Cost is bounded by construction.** Runs happen only when the reader presses
  the Assist, which states the Transaction count and estimated cost first; never
  on page load or after a sync. Only Transactions never sent before are sent. The
  prompt runs from most to least stable (rules, pack brief and lists, reader
  facts, then the batch) so every batch in a run shares an identical prefix; a
  run uses one model, one `session_id`, and a `cache_control` marker at the end
  of the prefix; `ai_calls` records cached and cache-write tokens so caching is
  measured, not assumed.

## Considered options

- **Deterministic matching on Category.** Rejected: Categories are the reader's
  own, so the pack cannot name which ones hold work equipment, and a monitor
  filed under "Shopping" would be missed.
- **Manual marking only.** Kept as always available, but not the only path: a
  year has too many Transactions to read by eye.
- **A prompt the reader edits in Settings.** Rejected: free text among the
  instructions could undo the rules (no arithmetic, no savings, closed answers),
  and proposals would stop being reproducible from the code.
- **Withhold items above the threshold.** Rejected: it would drop the most
  expensive items, the ones that matter most, when every input to the schedule
  is a fact Khipu holds or the reader can state.

## Consequences

- `FormReading` gains `employment`, a new route on the Tax year, and `TaxFacts`
  gains a Work expense slice. The issue's "no change to the port" was wrong.
- Anlage N's wage lines are not derived: they are copied from the employer's
  Lohnsteuerbescheinigung, which the pack lists as a document, as Anlage KAP's
  certificate lines are.
- Each Work expense adds its receipt to the pack's document list.
- The template is built for this task only, shaped so the other AI tasks can
  move onto it; migrating them is separate work.
- The German rules (the low-value threshold, the one-year life for computer
  hardware and software, the treatment of minor private use) were recalled, not
  read from the law. They are verified against EStG and the BMF letters before
  the spec fixes them.
- Home-office and commuting allowances are not Transactions and are out of
  scope here.

## Addendum: what the pack computes, after the rules were read (#56, #60)

Verification amended three points above, and building the arithmetic settled the rest.

- **No withheld band.** The limit is tested on the net price and the deduction is
  what was paid (R 9.12 LStR). A price at or under the limit passes on the limit
  alone, and one over the limit plus the standard VAT is over it whatever the rate.
  Only a price between the two needs the net, and Khipu takes the STANDARD rate in
  force on the purchase date (§12 Abs. 1 UStG, 16 % from 2020-07-01 to 2020-12-31
  under §28 Abs. 1), says in the workings that it assumed the price carried VAT, and
  withholds a kind whose goods usually carry the reduced rate (books).
- **A computer item above the limit** takes the one-year life (BMF 22.02.2022, from
  the Tax year 2021) in full in the purchase year, with no one-twelfth cut. Peripherals
  and software skip the limit test, because whether a peripheral can be a low-value
  good on its own is not verified; from 2021 the result is the same at every price,
  and before 2021 they are withheld.
- **Every other kind above the limit has no verified useful life**, so the line is
  withheld, naming the item, until the reader gives one (`setWorkExpenseUsefulLife`).
  The monthly pro rata applies to those, and each later Tax year shows its slice.
- **The work share is applied as the reader gave it**, with no 10 % rule, and the
  limit is tested on the whole price before the share.
- **One withheld item withholds the line it would be summed on**, and every item's
  receipt is listed whether or not its figure is known yet.

## Addendum: where the year's occupation is kept (#61)

- **It is its own row, keyed by year.** `tax_occupations` holds the occupation the reader
  confirmed for a Tax year, one row per year, written only by `updateTaxOccupation`. It is
  not a column on the residence row because a year may have no residence row (the open
  year falls back to the profile's country) and the occupation is a fact about the person,
  not the country. No row means NOT CONFIRMED, which is a different fact from confirmed as
  nothing; a blank value clears the row.
- **The profile's value is an offer and nothing more.** The Employment reading prefills the
  box from the profile and says it is not yet the year's. Confirming it, or stating a
  different value, writes the year only; no Operation here writes the profile, and a later
  profile edit never moves a confirmed year.
- **The Filed snapshot keeps it.** `tax_filed_snapshots.occupation` is the year's confirmed
  occupation on the day it was marked Filed, null when none was, never the profile's. Filing
  again re-baselines it with the figures. Confirming after filing changes what the year says
  now and leaves the snapshot alone; the page shows both.
- **How the proposal run (#62) reads it:** `yearOccupation(scope, year)` in
  `src/lib/tax/occupation.ts` answers `confirmed` with the value or `unconfirmed` with the
  profile's value as the thing to offer. A run for a year that is `unconfirmed` must say so
  rather than treat the offer as the year's.

## Addendum: how the proposal run is bounded and what it remembers (#62)

- **"Sent before" is a row in `work_expenses`, in any state.** A Transaction a model was shown and named nothing
  for is remembered as `screened`, a fourth state of the same table, not a new table: "sent at most once" and "at
  most one Work expense" stay one uniqueness rule, and no migration was needed. A `screened` row counts for nothing
  and is listed nowhere; the reader's own mark takes it over, and undoing that mark puts the memory back, so the
  Transaction is still not sent twice. A failed batch writes nothing, so its Transactions are asked again.
- **Bounds:** batches of 200, at most 600 Transactions per press (the rest waits, oldest first), one model list,
  one session id and one byte-identical prefix per run. The Assist states the count and an estimate before the
  press. The estimate uses an ASSUMED list price for the default model (not read from the provider, and the reader
  may have chosen another), so it is worded "about" and names that assumption; the measured cost is the `ai_calls`
  record.
- **The model answers with a Form line key as a hint.** The pack decides the line from the price, and the prompt
  says so, so the model is never asked to compare a price with the limit.
- **Confirm refuses an item kind outside the pack's list**, and so does a manual mark for a year whose pack
  declares one; a year with no pack that declares a list keeps the shape check only.
