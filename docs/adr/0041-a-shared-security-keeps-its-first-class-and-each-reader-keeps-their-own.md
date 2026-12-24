# 41. A shared Security keeps its first class, and each reader keeps their own

Date: 2026-12-12

Status: Accepted. Implemented in migration 000033 (`security_labels`).
Amends the "Security" entry of `GLOSSARY.md` and the `Securities.upsert`
contract in `src/domain/market.ts`. Leaves ADR-0004's reason for a global
`securities` table unchanged.

## Context

`securities` is one row per instrument, shared by every reader who holds it, so
a listing is resolved once and its history fetched once. `prices` joins it on
symbol, which is why it carries no `user_id` (ADR-0004, `src/domain/market.ts`).

The price sync filed every reader's holdings into that row with
`name = excluded.name` and `asset_class = coalesce(excluded, stored)`. The
last reader to sync decided the name and the class for everybody, and any
non-null class won, including the adapter's `unknown`. On a deployment with
more than one reader:

- reader B importing an ISIN reader A holds renamed A's instrument in A's
  settings and lots;
- the class decided A's German tax treatment (fund or share, Anlage KAP or the
  crypto ledger), because the tax read took the shared class before A's own;
- the class routes pricing (`src/lib/prices/routing.ts`), so `crypto` on a
  stock ISIN sent A's position to the crypto exchange until it resolved;
- the settings list and its coverage hint read the whole table, so every reader
  saw every other reader's instruments by name and ISIN.

None of this needed an attacker. Two readers whose brokers report one ISIN under
different classes produced the same flip, decided by sync order.

## Decision

**The shared row holds what is true of the listing. What a reader's import says
about the instrument lives on that reader's side.**

1. `security_labels`, keyed `(user_id, security_id)` on the scoped store, holds
   the name and class each reader's own imports gave. The price sync writes it
   beside the shared upsert. Within one reader the class is coalesced incoming
   over stored, so the trade-history pass (which carries none) does not erase
   the class a sold holding once gave. It is stored rather than derived from
   holdings because a holding is a snapshot: a coin sold in full leaves no row.
2. **The shared row's class is first-known-wins.** The upsert is
   `coalesce(stored, excluded)`, `unknown` is sent as null, and the name is set
   on insert only. A later import fills a class only while it is null.
3. **The shared row's pricing routes on the shared row, never on a reader's
   label.** `providerIdFor` reads the stored `provider` once resolution has
   succeeded, and before that the shared class from point 2. A listing is
   resolved and priced once for everybody, so it can follow only one class.
   That class cannot be changed by an import, so routing is stable under any
   later import. *Amended after the re-audit (see Consequences):* a reader
   whose own class routes to the OTHER provider is resolved and priced there
   on a listing of their own (`readerRoute`), which never touches the shared
   row.
4. **A disagreement is said, not settled.** When a reader's own class differs
   from the class pricing routes on, `readerSecurities` reports `classConflict`.
   The settings row shows it and the price sync adds it to its warnings. Neither
   side is overwritten.
5. **Reader-facing reads go through `readerSecurities`.** That function
   narrows to the reader's own instruments (held, traded or labelled) and
   lays their name and class over the shared row. The tax read takes the
   reader's own class and never decides `coin` from the shared row. The
   importer names a rebuilt position from the reader's labels, never the shared
   row. Symbol resolution searches by the reader's name and tries the reader's
   ticker hint, and an answer only that text found stays the reader's (see
   Consequences).

The same change narrows the price sync to the syncing reader's own symbols and
currencies, and validates property and loan currencies against ISO 4217 at
write. Both were the other way one reader's input reached every reader's sync.

## Consequences

- One reader can no longer rename, reclassify or reroute another reader's
  instrument with an import made after theirs.
- **The first reader to file an ISIN still sets the class the shared row
  routes on, for good.** This consequence used to say the window "closes at the
  first success" because a stock ISIN filed as a coin finds no pair. The
  re-audit showed the premise false (F-2085e9813c): the exchange matches
  whatever coin shares the name's first letters, the success pins `provider`
  on the shared row, and every later reader's correction was then verified at
  the exchange, so a correct stock ticker was refused. The first filing locked
  every later reader out of their own price.

  What is true now: the shared row still follows the first class, and nothing
  re-derives it. A reader whose OWN class routes to the other provider
  (`readerRoute` in `src/lib/prices/routing.ts`) is resolved by their sync at
  that provider, can set a symbol verified there, and is fetched and valued on
  it; all of it is stored as their own override (`security_overrides`), so no
  reader's listing is decided by another's filing. Their class disagreeing is
  still said (`classConflict`). A reader whose import named NO class has no
  route of their own, so a symbol they set is verified at the shared row's
  provider and, failing that, at the other one. Every override records the
  provider that verified or resolved it (`security_overrides.provider`), and
  history and the live view both price it there (`readerListings`). What a
  reader with NO override sees is still the shared listing: if their own route
  finds nothing, they are valued on the first filer's listing, with the
  disagreement named beside it.
- **An answer found only by one reader's own text stays that reader's**
  (X-a464344600). Two texts come from the reader's import: their label, which
  resolution searches by when nothing else gives a candidate, and their ticker
  hint, which a provider takes without checking it against the ISIN (and which,
  at the exchange, is the only input). When the answer came from either and
  from no ISIN-corroborated candidate (the provider's own ISIN search, or
  openFIGI's listings), the provider reports it (`Resolution.matchedOn`:
  `name` or `hint`), the sync pins the answer as that reader's override, and
  the shared row stays unresolved for every other reader to resolve on their
  own. A row with no ISIN (a coin) is exempt: its key was minted from that same
  text, so every reader of it filed the same text.
- **A listing is resolved once, and the port enforces it.** `securities.resolve`
  writes only while the row's `symbol` is null and reports whether it wrote
  (F-da5c13f792). Two readers' syncs racing to resolve one row leave the first
  answer in place; the in-memory "pending" filter was never atomic.
- The shared `name` is now the name an instrument was first filed under. No
  reader-facing read takes it.
- A reader's settings list is empty for an instrument they neither hold nor
  traded, which is correct. Existing readers get their labels at their next
  price sync. Until then the read falls back to their holdings and trades.
- Rejected: a `user_id` on `securities`. It would break the symbol join for
  everyone but the owner, which is ADR-0004's reason for the global table.
- Rejected: last-writer-wins with an audit trail. It records the overwrite and
  still lets it happen.
