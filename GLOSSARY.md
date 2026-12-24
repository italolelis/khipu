# Khipu

A self-hosted wealth-management app for a person or a household: you run it
yourself, and each reader's data is kept apart from every other reader's. Its
first rule is that it never shows a number it cannot defend, so most of the
language below exists to separate what is known from what is merely expected.

## Language

### Money already known vs money merely expected

**Transaction**:
Value that has moved, imported from a bank or entered by hand. The grain of the
whole system — every aggregate is derived from these on read.

Usually money, and it was defined as money until crypto arrived. A coin-to-coin
swap moves none: it is still two Transactions, one disposing and one acquiring,
each valued at that day's close with the basis stated. Widening the word was
preferred to inventing a second grain, because a second grain is a second place
every total has to remember to look. A leg that cannot be priced is refused
rather than recorded at zero — a zero basis reads as pure gain for ever.

**Expectation**:
A charge somebody has committed to that has not happened yet. Always dated
strictly in the future; the boundary with Transaction is today and nothing
straddles it.
_Avoid_: Forecast, projection, prediction

**Commitment scope**:
Which kind of Expectation a charge is: subscriptions, memberships and insurance (what a
reader could cancel), other recurring costs (rent, utilities, childcare), or property
(instalments, loan repayments, costs invoiced and unpaid). Declared by the source that emits
the charge. "Committed" is never a bare word on a screen: a figure says which scopes it holds,
and Cashflow's Committed tab adds them up from the same charges, so its rows sum to its total.
_Avoid_: Category (that is the reader's filing), kind (a subscription's own `kind` is finer)

**Balance**:
What an account holds, at a stated date. Two provenances and they are not
interchangeable — `reported`, which the institution said, and `derived`, which
Khipu summed from the account's own Transactions because the Source states none.

REPORTED IS WHAT YOU RECONCILE AGAINST, so it always wins and nothing is computed
beside it: two definitions of one number disagree the moment a row is missing.
Derived exists because declining to state a figure was costing more than it
bought — an account holding a few thousand euros read as `0` in net worth, since a
missing snapshot and a balance of nothing were the same thing to the read model.

WHAT AN ACCOUNT HOLDS, NOT WHAT IT CAN SPEND, and the difference only surfaces on
a Source that states both. The whole pot is the Balance: money the institution
has earmarked against a pending card authorisation is reserved and still owned,
and a savings pot invested in a fund has a worth and no cash in it at all.
Reporting the spendable figure instead would drop an account by the size of a
reservation with nothing on screen to explain it — the same defect again,
arriving in instalments rather than all at once.
_Avoid_: Available, and Spendable — those name a figure Khipu does not show.

A STATEMENT'S BALANCE IS DATED BY THE FILE IT CAME FROM, never by the day it was
imported. An API Source observed its figure a moment ago, so today is its date. A
Statement's figure was true at the end of the window the reader exported, and
stamped with the import day a July file entered in August reads as a fresh
August figure.

A DERIVED BALANCE IS ONLY HONEST WHEN THE ROWS REACH THE ACCOUNT'S OPENING.
Summed over a history that starts mid-life it is the movement over that window,
which looks exactly like a balance and is wrong by whatever was carried in. So
the five preconditions in `lib/balances.ts` refuse far more often than they
produce, and a refusal leaves the figure visibly missing rather than plausibly
wrong.
_Avoid_: Snapshot for the derived kind — a snapshot is something that was taken,
and this was not.

### What is owned in markets

These four were load-bearing in code and absent from this glossary until crypto
needed to lean on them. Defining them first was cheaper than adding a second
asset class on top of an absence.

**Security**:
A tradable instrument the app can price, identified by an opaque key. That key
is an ISIN wherever one exists, because an ISIN is guaranteed by somebody else;
where none exists it is a namespaced substitute and the guarantee is weaker.
Global, not per-owner: an identifier-to-ticker mapping is shared knowledge.
What is personal sits beside it: a correction to the listing, and the name and
asset class the reader's own imports gave it (ADR-0041). The shared row keeps
the first class it learned, which routes the shared row's pricing; a reader
whose own class routes to the other provider is priced there on a listing of
their own.

**Holding**:
A quantity of one Security owned right now, in one account, with what was paid
for it. A snapshot — replaced wholesale per source on import, never appended to.

**Position**:
A Holding with everything derivable about it attached: current value, gain,
weight in the portfolio. Computed on read, never stored.
_Avoid_: Using Holding and Position interchangeably — one is recorded, the
other is derived, and the distinction is which of them can be wrong.

**Investments value**:
What the reader's investments count for in net worth: each Position at its
market value when it has a price, the rest At cost, plus the cash a broker
holds. A Reported value of zero, or none at all, is no price; a hand-entered
zero is a price.
_Avoid_: Cost floor, floor. A falling Position counts below its cost; nothing
here is bounded by what was paid.

**Reported value**:
The value a Source states for a Holding on its own account, beside the one Khipu
works out from a price. A Source that sends zero for something it cannot price
has not said the Holding is worthless, so a zero here is no price at all.
_Avoid_: Provider value — Provider is the price feed, a different thing that
also yields a value.

**Mixed basis**:
An Investments value that includes at least one Position At cost. Always said
beside the figure, with the Positions named, because a total that is part
market and part cost looks exactly like one that is all market.
_Avoid_: Partial, estimated. Every part of it is a known figure; what differs
is what kind.

**Time-weighted return**:
The return of the investments, with the timing and size of contributions
stripped out, reconstructed from the share count held on each day. The number to
compare against an index. Distinct from the money-weighted return, which keeps
the timing and so measures the owner's experience rather than the investments.
_Avoid_: Performance, growth — both hide which of the two is meant.

**Observation**:
A day on which the portfolio was measured and moved. Not a calendar day, and not
a trading day either: a day the value did not change is dropped, because nothing
was learned on it, and what remains depends on what is held. Volatility is
annualised by how many of these a year of the series holds — counted, never
assumed. A broad multi-exchange portfolio can sit near 260 a year rather than the 252
of a trading calendar, because many instruments across several exchanges with
FX underneath leave almost no weekday quiet; a portfolio holding a coin would reach
365.
_Avoid_: Trading day — it names a property of an exchange, and this is a
property of what the owner holds.

**Lot**:
One acquisition, kept whole rather than folded into a position's total — its
date, how much of it is still held, and what one unit of it cost gross of fees.
Derived from the trade history on read and never stored, because a position's
cost is already fully determined by its trades and a stored copy is a second
answer waiting to disagree with the first.
_Avoid_: Tax lot — the word imports a tax treatment this app does not offer. A
Lot is a date and a number.

**Disposal order**:
Which Lot a sale consumes, and this app's is FIRST IN, FIRST OUT. One order
rather than a preference: FIFO, LIFO and highest-cost-first each produce a
different gain from identical trades, all of them plausible, and a portfolio
that changed between them would report a different history with nothing on
screen to say why. Named in code as `DISPOSAL_ORDER` so a screen can state it
wherever it changes a figure.

**Realised gain**:
What a Disposal actually made: its proceeds less the cost basis of the Lots it
consumed. Distinct from the unrealised gain on a Position, and the distinction is
which of them can still change — an unrealised figure moves with tomorrow's price
and a realised one never moves again.

Computed by `lots.ts` since per-lot cost basis arrived, and read by nothing until
a screen asked for it. A sum of realised gains is NOT a return: it says what was
made on what was sold and nothing about what holding it instead would have done,
which is the time-weighted return's question.
_Avoid_: Profit, P&L — both are used for the unrealised figure just as often, and
this app needs the two words to stay apart. Also avoid presenting it by tax year
as though that made it a tax figure: it is proceeds less cost, and the app
computes no liability from it. The one place realised gains are grouped by Tax
year is the Tax pack, where they are Form inputs under the jurisdiction's own
disposal rule and currency conversion, labelled as such (ADR-0036).

**Return of capital**:
Cash a Security pays out that is the owner's own money coming back rather than
anything it earned. It lowers what the remaining shares cost; it is not a
dividend. Counted as one, a fund that returns capital looks like it yields more
than it does, and the overstatement grows with every payment. Kept apart from
dividends from the moment it is imported, so nothing has to separate them later.
_Avoid_: Dividend, distribution, yield. Each of those counts it as income.

**Corporate action**:
A change to a holding made by the company rather than by the owner: a split, an
ISIN change, a spin-off. It moves share counts without moving money. A split is
known once, from the price feed, and never from a Statement too. Learned from
both, it is applied twice, and the position reads several times its real size.
Its own cash lines, the two sides of an ISIN change or a split's adjustment,
are internal and never income or spending: they are one event booked twice, and
filed separately they read as a large income and an equal spend in one month.
The exception is Cash in lieu.
_Avoid_: Trade. No order was placed and nothing was paid.

**Cash in lieu**:
Money paid instead of a fractional share that a Corporate action could not
deliver, such as the odd fraction left by a spin-off. Unlike the rest of a
Corporate action's cash, it was really paid, so it is income on the Security.
_Avoid_: Dividend. Nothing was distributed from earnings; a share was bought
back from the owner at a price they did not choose.

**Refused disposal**:
A sale of more than the Lots on record account for. Reported with the unmatched
quantity rather than carried as a negative Lot, which would make a position owe
units and quietly poison everything derived from it. The ordinary causes are
real: a partial export missing the purchases, or a spin-off arriving without
one. Five instruments in this database are in exactly that state.

**Refused trade**:
The wider term, and the one a screen has to use: any trade the ledger would not
take. A Refused disposal is one of four kinds. The others are units that arrived
with no cost to spread over them, a unit cost that is not a number, and a trade
in a currency with no published rate on its date — which is not a disposal at
all, and can be a purchase.

Each carries its KIND rather than leaving a reader to infer one from its
sentence, because the four are different problems with different fixes: a missing
purchase to re-import, an arrival the app will not invent a basis for (see khipu-private#31),
or a rate that was never published. Every one of them is reported with a positive
quantity, and what the quantity is OF depends on the kind.
_Avoid_: calling all four "unmatched", which is true of one. Nothing was being
matched when a purchase arrived free of charge, and a screen saying so sends the
reader hunting a purchase that was never missing.

A Refused trade of the arrived-with-no-cost kind is what leaves a
Cost-unknown position behind it: the ledger will not invent a basis for the
units, so the portfolio will not invent a gain for them.

**Cost-unknown position**:
A Position with shares and a cost Khipu cannot derive from the imported history:
an ISIN change whose two legs could not be paired, a spin-off, an airdrop, or a
history that only partly covers the shares. Left out of the aggregate gain and
named beside it, never counted at a cost of nothing, because measured against
nothing the whole market value reads as gain. A cost that is only partly known
is unknown: a partial basis looks complete. ADR-0019.
_Avoid_: Free shares, zero-cost. Both state a cost, and the point is that
there is none to state.

### Crypto

**Coin**:
A Security whose key is a namespaced ticker — `coin:BTC` — because crypto has no
ISIN and no cross-source standard. The key guarantees only that the source
called it that. It does NOT guarantee which chain, which contract, or which of
two things sharing a ticker is meant; a coin is told apart from a near-namesake
at resolution, where an exact match on the exchange's own base asset refuses
`ETH` against `ETHW`.
_Avoid_: Token, asset, currency — the first two are broader than what is
modelled, and the third collides with the reporting currency.

**Coin pair**:
What a Coin resolves to, and the crypto equivalent of a listing: `BTCEUR` at one
exchange. Resolved once, stored, and correctable by hand, exactly as a
Security's symbol is. THE SYMBOL IS THE CURRENCY — `BTCEUR` and `BTCUSDT` both
answer "what is Bitcoin worth" and only one answers in euros — so the reporting
currency is preferred wherever a pair in it exists, and where none does the
pair's own currency travels with the quote to be converted rather than added at
par. A Coin is routed to the crypto provider because it IS a Coin, established
at import; nothing is routed there by inference from the shape of an identifier.
_Avoid_: Ticker — a Coin's ticker is BTC, which is not a pair and prices
nothing on its own.

**Stablecoin quote**:
A Coin pair denominated in USDT or USDC, which is most of them — the deep books
on an exchange are the stablecoins, and no rate is published for either. Such a
quote is CONVERTED AS THOUGH IT WERE US DOLLARS, which is the one simplification
in crypto pricing and is stated rather than assumed. It is not a case of
Unconvertible and must not become one: refusing it does not produce a safer
figure, it produces no figure, and the Holding then drops out of the total it
belongs in. What it costs: a depeg is invisible here, and would price the
position wrong by the gap.

THE SAME HOLDS FOR A TRADE. A fill against USDT or USDC is costed at the
amount the exchange recorded, converted as US dollars on the day — not skipped
as a coin-for-coin swap, because the price is in the data. A fill against any
other coin (BTC, BNB) has no recorded money price and stays a swap.
_Avoid_: "at par" — the quote is converted, and the simplification is about
which currency it is converted FROM.

**Reward**:
A Coin that arrives without money being spent — staking yield, a referral, an
airdrop. RECORDED AS INCOME AT ITS MARKET VALUE ON THE DAY IT ARRIVED, which
becomes the Lot's cost basis. Decided ahead of any implementation, because the
alternative — a zero-cost Lot, no income, the whole eventual value a gain —
produces different figures for ever and could not be changed afterwards without
restating history.

_Why this way._ Four things already in the app point the same direction, and
none of them was decided for crypto:

- **Transaction**, above, already refuses a leg it cannot price rather than
  recording it at zero, in as many words: a zero basis reads as pure gain for
  ever. A zero-cost Lot is that same figure by another route.
- `buildLots` refuses a zero-cost acquisition outright, so the code cannot hold
  one. Choosing the other treatment would mean reversing a guard written to stop
  exactly this number.
- **Dividend** is the nearest prior art and is the same shape: value arriving
  without being bought, recorded at what it was worth, and counted as return
  rather than as money the owner paid in.
- Germany, for a German resident, taxes staking yield as other income at market
  value on receipt (§22 Nr. 3 EStG), and that value is then the acquisition
  cost. The treatment and the local law agree, which is not always available.

_What follows from it._ A Reward is an acquisition, so its Holding period starts
the day it arrived and not the day the position was opened. It is NOT a
contribution: a return figure that counted it as money paid in would understate
the return, and one that counted its value as gain without a basis would
overstate it — the same distinction `loadIncome` already draws for dividends.
Where no price exists for the day it arrived, the row is refused rather than
given a basis of zero.

_How it is stored._ A Transaction that moves NO money — `amount` 0, because none
moved — with the units as its quantity, the day's close as its price, a
description that leads with `REWARD`, and marked internal so it never waits in
Uncategorised. The basis is quantity × price; `lib/rewards.ts` is the one place
that reads a row as a Reward, and both lot ledgers ask it. Amount 0 is also what
makes the "not a contribution" rule hold with no special case: the performance
walk adds the units and no flow, so their value arrives as return. A row with the
same shape that does NOT lead with `REWARD` — a transfer in some broker stamps
with the day's price — is still refused as uncosted, because nothing has said what
that cost.

_Where it is read today._ Kraken only, in the one shape observed on a real
account (2026-10-02): `type: "staking"`, empty subtype, credited to the spot code,
commission as a separate fee in the coin. The price is Kraken's own daily close
for the day it arrived, finished days only — a stored price is never rewritten on
a re-sync, so a basis read off the day still trading would be frozen at whatever
minute the sync ran. bunq's rewards have still never been seen, and are refused
by name.

_Not built._ No row of this kind has ever been observed — the export on disk
holds a single purchase, and bunq's own documentation does not describe staking
as a product. Until one exists, the importer refuses any kind it has not seen and
names it, which is asserted rather than assumed.
_Avoid_: Free coins, bonus — both imply no cost basis, which is the treatment
this entry rejects.

**Crypto trade**:
A purchase, sale or swap of a Coin. Where money was involved it is the bank
Transaction that already exists, ENRICHED with the coin, quantity and price the
bank feed does not carry — not a second Transaction, which would count the same
euros twice.

**Coin custody**:
The account kind a Coin is held in. Deliberately neither liquid nor brokerage,
so that a balance recorded against it can never be added to net worth as cash
while the coin's value is already counted in the Holding. Structural, so it is
not a rule anybody has to remember.

Out of scope, and named rather than left ambiguous: manual coin entry, DeFi,
on-chain wallets and self-custody. An exchange's own API is a Route like any
other (Kraken, Binance). A holding
period is deferred rather than rejected — it needs Lots, which now exist for
every asset class, so what is left is deciding what to show.

### Employer equity

The words for equity received for working somewhere, which is a different asset
from anything else the app holds: no market, no quote, and a value that is a
sentence in a contract rather than a fact about a price.

**Grant**:
One award, on one date, under one plan, from one employer. The unit of record —
a person accumulates grants, and the history of them is the point.
_Avoid_: Package, allocation, award — the first two are HR words for a whole
compensation offer, of which a grant is one line.

**Unit**:
What a grant is counted in. A unit is deliberately not a Share: an RSU becomes a
share, a VSOP never does, and calling both "shares" is what makes a phantom plan
read as ownership.
_Avoid_: Share, option — both are true of one instrument and false of another.

**Tranche**:
A dated portion of a grant that vests together. A vesting schedule is a list of
tranches; a cliff is the first one being large and late.
_Avoid_: Instalment — that word belongs to Property's payment plan and means
money leaving, not units arriving.

**Vested**:
Units whose tranche date has passed. The only units a Scenario value may be
computed over, because unvested units are conditional on staying employed —
which is a second assumption the reader has not been asked for.
_Avoid_: Owned, earned. Vested VSOPs are neither.

**Strike**:
What a unit must be paid for, or measured against, before it is worth anything.
An option's exercise price and a VSOP's base price behave identically here — a
grant is underwater when the share price is below it — so one word covers both
and the plan type says which it legally is.
_Avoid_: Exercise price, base price, Basispreis — each is right for one
instrument, and the arithmetic is the same for all of them.

**Hurdle**:
An exit value below which a plan pays nothing at all, whatever the strike. A
separate gate from the strike and routinely present in German VSOPs; omitting it
makes every scenario wrong in the optimistic direction.
_Avoid_: Threshold, floor.

**Share price**:
A price per share the READER put on file, with the date they put it on and where
it came from — a round, a secondary offer, or their own estimate. Nothing
refreshes it. Nothing can: a private company has no feed, which is the whole
reason this section is shaped the way it is.
_Avoid_: Market value, valuation, FMV. The first two are used elsewhere in this
app for figures a provider or a surveyor produced.

**Scenario value**:
`max(0, share price − strike) × vested units`, always printed with the
assumption and its date beside it. Conditional by construction, never stored,
and never summed with anything — least of all net worth.
_Avoid_: Value, worth, potential value, probable value. There is no
distribution here, only one number somebody typed, so any word implying
probability is a claim the app cannot support.

**Liquidation**:
A grant, or part of one, converting into money that actually arrived — an exit,
a tender, a secondary. Linked to the Transaction that settled it, so the figure
is checkable and so the same euro is not counted once by the bank feed and again
by this section.
_Avoid_: Exit, payout, sale — the first names an event at the company, and this
is an event on one person's grant.

**Cancelled**:
A grant that ended having produced nothing — a bad-leaver clause, an unexercised
option past its window, a plan wound up. Recorded rather than deleted, because
"what employer equity has actually paid me" is only honest if the noughts are in
it.
_Avoid_: Lost, forfeited, expired — all three are causes; this is the outcome,
and the cause is a separate recorded field.

**Suggested term**:
A value the model read out of a text, such as a headline valuation in a
financing article, never persisted until the reader confirms it, and carrying
the sentence it came from.
Exactly the Suggested cost pattern, applied to prose instead of a rate.
_Avoid_: Extracted term, parsed value — both imply it is already a fact.

### Property

**Property**:
A building or plot the owner has contracted to buy, whether or not it exists
yet or has been handed over.
_Avoid_: Real estate, asset

**Suggested cost**:
What a jurisdiction pack expects buying to involve — a rate or a range, priced
against a purchase. Never persisted; it prefills a field the owner confirms.
_Avoid_: Estimated cost, default cost

**Committed cost**:
A cost that is invoiced or contractually due but unpaid. Certain, but not yet
money that has moved, so it belongs in the forecast rather than the balance
sheet.
_Avoid_: Accrued cost, pending cost

**Incurred cost**:
A cost that has been paid. The only kind that counts toward what a property
cost, and ideally linked to the Transaction that settled it.
_Avoid_: Actual cost, real cost

**Acquisition cost**:
An Incurred or Committed cost that bought part of the asset — transfer duty,
the purchase deed, an agent's commission. Capitalised.

**Financing cost**:
A cost that bought no asset, incurred only because the purchase was borrowed
against — registering a lender's charge, commitment fees. Expensed, never
capitalised. The same invoice frequently carries both, so the distinction is
declared rather than inferred.

**Running cost**:
A cost of owning rather than of buying — repairs, improvements, anything after
the purchase. Never part of At cost. Whether it adds to the cost base or is an
expense of the year depends on the work and the jurisdiction, which is why it is
neither an Acquisition nor a Financing cost rather than being forced into one.
_Avoid_: Maintenance cost, operating cost

**At cost**:
Purchase price plus Acquisition costs that have been Incurred. A fact,
checkable against Transactions, and the default figure a Property contributes
to net worth.

**Valuation**:
Somebody's claim about what a Property would fetch, carried with who made it,
when, and on what basis. Never a fact, and only some kinds may be believed as
an asset value.
_Avoid_: Current value, market value, worth

**Unit rate**:
A price per square metre, as a source states it — the form most residential
evidence actually comes in. THE MODEL REPORTS THE RATE AND THIS APP MULTIPLIES,
because "Arithmetic is never done by a model" is a non-negotiable and asking a
model not to multiply did not work: the first live valuation call multiplied
anyway and derived its upper bound from a rate its own basis never named, so a
figure on screen could not be traced to its own justification. Reporting the rate
makes every figure arithmetic this codebase performed over a number the model was
willing to name — divide any of them back by the area and the rate is one the
reply contains.

A rate with no floor area recorded produces no Valuation at all, and says so: the
rate presented as a price would be wrong by two orders of magnitude and would
read as a bargain.
_Avoid_: Price per m², Quadratmeterpreis, €/m² — the concept is the same in every
market and the app has one word for it.

**Loan**:
Borrowed money with its own rate, term and repayment method. One Property may
have several, and they need not share a fixed-rate expiry. May exist without a
Property, and may be agreed without being DRAWN.
_Avoid_: Mortgage, liability, debt

**Drawn**:
What the lender has actually handed over, against the FACILITY it agreed to. Only
what is drawn is Outstanding — a Loan signed and not yet called is owed nothing,
and interest accrues on the drawn amount alone. A new build is drawn in TRANCHES
over years, and the undrawn remainder carries a commitment charge of its own.
Where no drawdown is recorded the app treats the facility as handed over on the
first payment date, unless the Loan carries a commitment rate: that rate IS the
lender charging for money it has not handed over, so the drawdown cannot be
assumed and nothing is reported as owed until a tranche is recorded.
_Avoid_: Balance, principal — the first is what is left to repay, the second is
the facility, and neither is what has been handed over.

**Instalment plan**:
Payments owed directly to a seller, with no lender involved, typically before
the Property exists. Distinct from a Loan: no interest, no security, often no
title yet.

**Cost kind**:
The shape of a cost — a transfer duty, a deed, a registration, an agent, a
lender's charge. Structural and therefore core: every jurisdiction has the same
shapes even where the names and rates differ. Carries its own Acquisition,
Financing or Running purpose, which no jurisdiction changes.

**Jurisdiction pack**:
What one country adds to the country-neutral model. A pack plays two parts, and
a Property can meet a different country in each. AS THE PROPERTY'S COUNTRY it
supplies local names for Cost kinds, named regions and their duty rates, keyword
patterns that recognise a cost in a bank description, and that country's own
taxation of a sale, named as that country's. AS THE READER'S RESIDENCE it
supplies the rules of the reader's own tax: the Holding period, depreciation and
the forms. A country without one is not broken: it gets the neutral structure
and no figures. Silence is about figures, never about structure.

**Holding period**:
A date after which selling is treated differently, counted from the binding
contract rather than completion or handover — on an off-plan purchase those can
be years apart. Declared by the reader's residence and applied to every Property
wherever it is: a resident's own tax follows the resident, so a flat abroad has
the same date as one at home. Whether a treaty gives the Property's country the
right to tax the sale instead is not modelled, and is said beside the date.
_Avoid_: Speculation period, ownership period

**Claimed transaction**:
A Transaction a Property has taken as its own — a cost, an instalment or a loan
event. Claiming excludes it from the spending run rate, because it bought an
asset rather than being consumed, and stops any other feature proposing it as
something else.

**Unconvertible**:
An amount in a currency with no rate available. Never added to a total at par;
reported separately, and named both on the total it is missing from and on the
thing that holds it.

### What is being saved toward

The words for a target with a date on it. Retirement is one of these rather than
a section of its own — it is a Goal with a long date and two kinds of provision
behind it, and the question underneath is the same one: is this reachable, and
what breaks if it is not.

**Goal**:
A named amount, a date, and the accounts that fund it. The unit of record.
_Avoid_: Savings target, pot — the first names the money and this names the
intention; the second is what the money sits in.

**Funding source**:
The accounts whose balance IS a Goal's progress. Progress is read from them
rather than recorded against the Goal, so the two cannot disagree — a figure
kept on the Goal would drift a little further every month nobody reconciled it,
which is the argument that keeps every other aggregate derived. A Goal with no
Funding source has no progress rather than a progress of zero.
_Avoid_: Linked account, savings pot.

**Contribution**:
Money the owner paid in, as against money the investments made. Load-bearing
long before this section existed and never written down: Time-weighted return
is defined by stripping the timing of these out, and a Reward is explicitly not
one.
_Avoid_: Deposit, payment in.

**Pace**:
What has actually been arriving in a Funding source, over a window that is
always named beside it. Read from Transactions and not from a change in
balance: balances are recorded only when a source syncs, so a rate derived from
them would be a shape invented by sync timing — the same reason net worth
carries no trend of its own.
_Avoid_: Savings rate — that already means what share of income is invested,
and it describes a month rather than a Goal.

**Required funding**:
What must go into a Goal each month from today for it to reach its target on
its date. Measured against the surplus PLUS whatever already funds it, because a
standing transfer into the Funding source is money already committed to this
Goal; asking for it again would tell a diligent saver to find money they are
already saving, and would count it twice across competing Goals.
_Avoid_: Required contribution — Contribution above is money into investments,
and one word carrying two definitions is how a figure comes to mean both.

**Reachable**:
Whether a Goal's Required funding fits the share of surplus left once the Goals
ahead of it are served. A property of the whole SET and never of one Goal:
three Goals each reachable alone can be jointly impossible, and that is the only
version of the question worth answering.
_Avoid_: On track, achievable — both read as a fact about a single Goal.

**Funded pension**:
Retirement provision held as Holdings in an account of its own, so its value is
those Holdings priced like any other and nothing about it is typed in. Counted
once, as the Holdings, and never also as a stated figure — the double count this
distinction exists to make impossible.
_Avoid_: Pension pot.

**Reported pension**:
Retirement provision that publishes one value and nothing else — an insurance
wrapper, or a scheme that sends a statement once a year. The figure is the
provider's and travels with the date they gave it, because nothing can refresh
it.
_Avoid_: Pension unqualified — the bare word covers this and a Funded pension
alike, and the difference is whether the app can see inside.

**State provision**:
An entitlement to income in retirement with no pot behind it. NEVER part of net
worth: there is no balance to hold, and giving it one would put an invented
figure into the total this app is least entitled to invent in. It belongs to the
projection, as income arriving, not to the balance sheet.
_Avoid_: State pension — it is the word "pension" that invites somebody to give
it a current value.

**Projected pot**:
What a Funded or Reported pension is expected to be worth at a retirement date,
printed only with the assumptions that produced it. Conditional by construction,
never stored, and never summed with anything — the treatment Scenario value
already gets, for the same reason.
_Avoid_: Retirement savings, expected value — both read as something measured.

**Shortfall**:
The gap between the income a Projected pot and State provision would produce and
the income the reader has said they want, stated in today's money.
_Avoid_: Gap, deficit.

### What the figures are held against

Two kinds of number the reader sets and Khipu measures against. Kept apart because
missing one is a fact about the household and crossing the other is only a reason
to look.

**Target**:
A level the household holds itself to, with no date: a savings rate, months of
committed spend held as cash. Falling short of one is a finding. It may give rise
to a Goal: an emergency fund of nine months becomes a named amount with a date
and accounts behind it, but the Target is the standard and the Goal is the plan.
_Avoid_: Goal (that has a date and funding), budget (that is a ceiling, not an
aim), threshold.

**Threshold**:
A sensitivity: the point past which Khipu flags something, such as a position's
share of the portfolio, the rate at which debt counts as expensive, or the yield
below which cash counts as idle. Every one has a default it can defend; a reader
changes one to disagree, not to describe themselves.
_Avoid_: Target, limit, policy. Not a Hurdle, which is a term of an equity plan.

### How spending is filed

Six words the app has leaned on since the beginning and never wrote down, which
is why "subcategory" had three possible meanings when it was first asked for.
They are here now because that question forced them to be settled.

**Bucket**:
What KIND of outgoing a Transaction is, from a fixed list of four — income, and
the three kinds of spending: fixed, invest, variable. Not a grouping the reader
invents: it is the distinction the cashflow doctrine is built on, so the set is
closed and adding to it changes what Committed and Discretionary mean.
_Avoid_: Type, group, section — all three read as something a reader may add to.

**Category**:
What a Transaction was FOR, in the reader's own words. Their vocabulary, not the
app's: created, renamed, merged and reordered freely, and the only classification
in the system that is a matter of opinion. Each one belongs to exactly one Bucket.
_Avoid_: Tag, label — both imply a Transaction may carry several, and every total
in this app is a tree walk that assumes exactly one.

**Parent category**:
A Category with others filed under it. Still an ordinary Category in every other
respect — it can be chosen for a Transaction, budgeted, and named by a Rule.
Being a parent adds children; it does not stop it being a place money goes.

**Subcategory**:
A Category filed under a Parent category. One level deep and no further: a
hierarchy a reader can edit without a tree control is worth more than an
arbitrary one they cannot.

INHERITS ITS PARENT'S BUCKET AND CANNOT OVERRIDE IT. A parent whose children
straddled buckets would be a Category that is partly contractual and partly
discretionary — which is two Categories, not one — and it would have no single
band to draw in a chart that groups by Bucket first. The cost is real and worth
stating: re-parenting can therefore change what a Transaction counts as, all the
way back through every month, so it is always shown before it happens.
_Avoid_: Child, sub-bucket. The first is fine in conversation and useless in a
picker; the second suggests the closed list above can be extended.

**Rule**:
A pattern that files matching Transactions into a Category, applied on import
and re-applied whenever the ruleset changes. The only way a model affects a
Category, and the reason it never classifies a Transaction directly: a pattern
produces the same answer on every run, and can be read, argued with and deleted.
Every Rule names its author, the reader or the model. The model may write one
without asking only for Transactions nothing has categorised yet, and such a Rule
stays unconfirmed until the reader confirms, edits or deletes it. A reader's Rule
outranks a model's, and a Category set by hand outranks any Rule.
_Avoid_: Filter — that narrows what is shown and changes nothing.

**Needs review**:
What is waiting for the reader's judgement about filing: Transactions that no
Rule and no hand has categorised, and the model's unconfirmed Rules, both grouped
by merchant so one answer settles many rows. Empty is a count of zero, not a dash.
_Avoid_: Inbox, to-do, pending. Pending is a bank's word for a Transaction that
has not settled, which is a different fact.

**Internal**:
A Transaction that moved money between the reader's own places and so counts as
neither income nor spending. Always says who decided: the Source itself, a Rule,
a pairing with the other leg, the reader's own name on a payment to somewhere
Khipu does not hold, or the reader by hand. The reader's decision outranks every
other one, and a re-import never reverses it.
_Avoid_: Excluded, hidden, ignored. The money was real; it only did not change
what the household owns.

**Own-name transfer**:
A payment to or from an account Khipu does not hold, recognised because the other
side names only the reader. Internal, with no second leg to show. It is a gap in
the DATA, not in the finances, and when such transfers are large next to a
month's income, that month's savings rate is withheld rather than guessed. A Rule
the reader writes outranks it, which is how a business in the reader's own name
is filed as income.
_Avoid_: Self-transfer, unmatched transfer. The first implies Khipu saw both
ends; the second says nothing about why the row is internal.

**Budget**:
A monthly ceiling on one Category. Set on any Category, parent or child; a
parent's spend against it includes everything filed under it. Budgeting a parent
AND its children can set limits that contradict each other, and the app reports
that rather than choosing a winner — the contradiction is the reader's to
resolve, and picking one silently would make a figure they never chose.
_Avoid_: Target, allowance, limit.

**Income stream**:
A Category in the income Bucket, named the way the reader thinks about where
money comes from: Salary, Dividends, Rent, Side work. Not a second thing beside
the Category: a deposit is filed in exactly one place, so "income by stream" and
"income by Category" can never disagree.
_Avoid_: Income source (a Source is an institution), revenue line.

**Left over**:
Money in, less what was spent and what was invested, over a window of Closed
months. The money that was given no job. Not the savings rate: investing counts
toward saving and is already subtracted here, so a month can save a fifth of its
income and leave nothing over.
_Avoid_: Surplus, unallocated surplus, savings.

**Living costs**:
Fixed costs and day-to-day spending: what it costs to live for a month, without
investing. What an emergency fund is measured in, and what the runway is divided
by: contributions are the first thing a shock stops, so counting them would make
the runway shorter the more a reader saves.
_Avoid_: Committed spend (that is a Commitment scope, looking forward), expenses.

### How data gets in

Four words the Settings page has used interchangeably since it was built, which
is why nine panels each explain themselves from scratch: with no agreed
vocabulary, every card has to define its own. Settled while asking why that page
carries 1,934 words.

**Source**:
An institution Khipu can get data from — a bank, a broker, an exchange. A
property of the outside world, not of this app: a Source exists whether or not
it is set up here, which is what lets one be described before it is supported.

NOT THE ADAPTER, and the code blurs this. `SourceAdapter` is the module that
knows how to read one Source, and `sources.ts` names both. The distinction earns
its place because a single Source can arrive by more than one Route — bunq has an
API and a separate crypto Statement — and "how many sources do I have" has to
mean institutions rather than code paths.
_Avoid_: Provider — reserved for a price feed, which is a different port.

**Route**:
One way a Source's data reaches Khipu: the Source's own API, a Statement the
reader uploads, or an Aggregator. An account belongs to its Source and never to a
Route, so moving an account to another Route does not make it a second account.

EACH ROUTE OWNS THE DAYS IT DELIVERED. Two Routes never both supply the same day
of one account: the one that arrived first keeps its days, and a newcomer fills
only the days outside them. Matching rows across Routes was rejected, because no
field beyond the amount is common to all of them — the same payment reads
differently on each, and two genuine identical payments read the same.

A Route whose last day has been set is RETIRED: its days and rows stay, and it
never fetches again. That is what the Route an account moved away from becomes.
_Avoid_: Transport — in the code that names `api | csv | pdf`, and an Aggregator
and a bank's own API are both `api`. Channel, Feed, Integration.

**Connection**:
Stored access to a Source — credentials the reader pasted, or a Consent they
gave at their bank — which Khipu can fetch with unattended. Four states and they
are not fewer: `configured` (saved, never tested), `connected` (tested and
working), `error` (tested and failing) and `expired` (a Consent that has ended,
by its date or by the reader withdrawing it, and is waiting for the reader at
their bank). Deriving "broken" from "not connected" would report an untested
Connection as a fault, and an expired one is not a fault either — it is the
arrangement ending as agreed, and only the reader can renew it — so the count of
each is kept separately.

A Connection is not a Source. The AI provider and the market-data feed both
store Connections and neither is a bank — which is how a headline reading
"3 sources" once appeared above a section reading "2 live".

**Aggregator**:
A licensed third party that reads a Source on the reader's behalf, under a
consent the reader gives at their own bank. It holds no money and is not a
Source: a bank read through an Aggregator is still that bank, so "how many
sources do I have" goes on counting institutions. The reader never needs the
word — to them, a bank is simply connected.
_Avoid_: Provider, which is reserved for a price feed. AISP and TPP, the
regulator's names for the role — right in research, opaque on screen.

**Consent**:
The reader's permission, given at their own bank, for an Aggregator to read
named accounts until a date. It ends on that date whatever Khipu does, can be
withdrawn at the bank without Khipu being told, and only the reader can renew
it — so a Connection resting on one is unattended only until then.
_Avoid_: Authorisation, which is the bank's step that grants a Consent and reads
like signing in to Khipu. Session, the Aggregator's own record of it, which
changes identity every time the Consent is renewed. Link.

**Application**:
The reader's own registration with their Aggregator, which every read of a bank
is signed under: an id the Aggregator issued and a private key Khipu made on the
server and never shows. One per reader, so a leaked key exposes only its owner.
It is a Connection's credential and not a Source or a bank, and the reader meets
the Aggregator's name only where they set it up. The key ages, and Khipu suggests
replacing it after a year; replacing it needs the reader to upload the new public
half before any bank reads again.
_Avoid_: App, Account (a bank account is a different thing), API key — the
Aggregator's credential is a key pair and only the public half is ever shared.

**Statement**:
A file the reader exported from a Source themselves. The reader's artefact, not
the app's: Khipu never creates one and cannot ask for it, which is why every
Statement arrives by upload and why a Source with no API is not a lesser Source,
merely one whose data the reader carries.

A WINDOW THE READER CHOSE, NOT THE WHOLE OF ANYTHING. Its bounds are a decision
somebody made in an export dialogue, so a Statement is silent about everything
outside them — which is why a Balance it states is stated AT ITS END DATE and not
at today, and why an account's history reaching back far enough is never something
a Statement can be assumed to prove. One Source can also emit several at once,
one per pot, and the empty ones are not failures: a pot with no movement in the
window still says it exists and what it holds.
_Avoid_: Export, upload, file — the first is the act, the second is the
transport, and the third says nothing about what is in it. Also History, which is
the thing a Statement is a window onto.

**Import**:
Reading a Statement into Transactions. Always previewed and never automatic: the
reader sees what would be added or changed, and nothing is written until they
accept. Re-importing the same Statement is safe by construction, because
Transactions are deduplicated on the Source's own identifier.

THE PREVIEW IS PART OF THE DEFINITION, not a feature of it. An Import that wrote
first and reported afterwards would be a different operation needing a different
word, and this one has already destroyed a depot once by being trusted to be
harmless.

**Closed month**:
A month that has ended and that every connected bank has synced past. The
figures describing a typical month, a year or a chosen timeframe are built from
these alone: a month still running, or one a broken connection left short, would
read as a change in the finances when it is a gap in the data — so a window that
reaches into one names it ("Sep 2026 not closed yet") rather than counting it.
_Avoid_: Complete month, full month — "full" already means a month a hand-built
aggregate sits behind, which is a different claim.

**Covered month**:
A month a Source has any transaction in, whatever those transactions add up to.
A typical month of spending divides by covered months, not by the calendar: a
month before a bank was connected is no month of zero spending. Not a Closed
month — a month long past, from before a Source was set up, is closed and
still not covered.
_Avoid_: Active month, month with data — a refund-only month nets to nothing
and is covered all the same.

### What a tax year asks for

Khipu prepares what a tax return asks for and never states what is owed. These
words keep that line visible: each names something the reader carries to a form
or to an advisor, and none of them is a liability. ADR-0036.

**Tax year**:
The period one jurisdiction assesses income over. The calendar year in most
countries; April to April in the United Kingdom. A Tax year is in one of six
states, and the reader sees which: OPEN while it has not ended, and everything
prepared for it is provisional; PREPARING once it has ended and its Tax pack is
not yet Filed; FILED; and, for a year with no Tax pack, the state that says why.
NO RESIDENCE when no residence is recorded for the year, which the reader can
set; CHANGED RESIDENCE for a year of moving country, which Khipu does not
prepare; and NO FORMS when the reader's residence that year has no forms in
Khipu, which is a gap in Khipu and not in the reader's affairs.
_Avoid_: Fiscal year (a company's), year — on its own it hides which of the two
calendars is meant.

**Form line**:
One numbered field on one official form, for one Tax year. The unit everything
here is keyed to, because every filing tool and every advisor ends at the same
form. Line numbers move between years, so a Form line always carries its year,
and a year whose layout is not yet known shows its figures without numbers rather
than under last year's.
_Avoid_: Box, field, entry — each is used by some tool for its own screen, and
the official line is the one thing they all share.

**Form input**:
The figure Khipu prepares for a Form line: arithmetic over facts it holds, plus a
rule the jurisdiction pack cites by its legal section, with the workings shown.
Never the tax due on it, never an allowance netted against a total, and never a
choice the law leaves to the reader: where there is one, each option's figure is
shown beside the other.
_Avoid_: Tax figure, tax amount — both suggest what is owed.

**Tax certificate**:
A bank's or broker's own statement of the figures for the Form lines it reports
on. A document the reader keeps, and one the checklist may name; Khipu neither
imports nor reads it, because its layout changes yearly and every issuer's
differs. A Form line the certificate states by definition (Anlage KAP Zeilen 7,
8 and 37 to 39) is a certificate line: the reader copies its figure from the
certificate, and what Khipu derives from the ledger is kept beside it as a
cross-check, any difference shown and never resolved.
_Avoid_: Tax statement, annual statement — a Statement is already the file a
Source exports.

**Line override**:
A figure the reader puts on a Form line in place of the one Khipu derived, for
whatever reason they have. It outranks the Form input, as any figure the reader
states outranks a computed one, and the derived figure stays beside it so a
difference is visible rather than lost.
_Avoid_: Correction — it says Khipu was wrong, which it may not have been.

**Tax pack**:
Everything Khipu prepares for one person and one Tax year: the Form inputs, their
workings, any Line overrides beside them, and the documents each line rests on.
What the reader types into filing software or hands to an advisor. A form filed
once per subject (Anlage V, once per let property) appears in the pack once per
subject, and each instance has its own lines, ticks, overrides and documents.
_Avoid_: Tax return — the return is what is filed, and "return" already means an
investment return everywhere else in this app. Tax report — suggests a finished
assessment.

**Filed**:
A Tax pack the reader has marked as submitted. Its Form inputs are kept as they
stood at that moment, so a later import that changes a figure shows as a change
since filing, something to tell the tax authority, rather than silently
rewriting what was sent.
_Avoid_: Submitted, closed, final — Khipu submits nothing, and a filed year can
still change underneath.

**Tax at source**:
Tax a payer kept back before the money arrived: a bank's tax on interest or
gains, a country's tax on a dividend it paid abroad. Recorded as its own
Transaction beside the payment it was taken from, so the payment's gross and the
cash received both stay facts. A Source that does not report it leaves the lines
that need it Withheld.
_Avoid_: Withheld tax, withholding — **Withheld** is Khipu declining to state a
figure, and the two would meet on every investment line.

**Tax classification**:
What one jurisdiction treats a Security as for tax: in Germany an equity, mixed
or real-estate fund, another fund, or no fund at all; in the United Kingdom a
reporting or non-reporting offshore fund. One per Security and jurisdiction,
carried with who said so: a Source, the reader, or a model's proposal the
reader confirmed. Never read off the Security's name.
_Avoid_: Tax class — the German Steuerklasse already uses it. Asset class — what
a fund holds, which is a different question with a different answer.

**Ownership share**:
The part of an Account or a Property that belongs to the reader, for the forms
that are filed per person. A joint account held half each puts half of its
interest on each person's form. Defaults to all of it, and every Form input
drawn from a shared one says the share it applied.
_Avoid_: Stake, split — a split already divides one Transaction between
Categories.

**Work expense**:
A Transaction the reader confirmed they spent for their job, with the share of
it that was for work. Only the reader's confirmation makes one: a model may
propose a Transaction, and a proposal is no figure until confirmed. It stays in
spending, unlike a Claimed transaction, and a Transaction cannot be both.
_Avoid_: Deduction, write-off — both suggest a saving, and Khipu never states
one. Claimed transaction — that is a Property's, and leaves spending.

### Whose money the figures cover

Every figure in Khipu is one person's until it is granted, and these four words
are the whole of how that stops being true. Settled in a grilling session before
any code, because the vocabulary decides the shape: `docs/roadmap.md` § 2.10 already
argued the mechanism and never named the nouns, and "account" was not available
to name any of them.

**Member**:
A person with their own Khipu sign-in who takes part in a Household. Not a new
kind of user — the same `users` row and the same sign-in as anybody else. The
word exists because a person needed one and every obvious candidate was taken.
_Avoid_: family member, partner, account. **Account** already means a bank
account and, separately, the sign-in identity behind the avatar; a third meaning
is how a schema comes to have three things called the same thing.

**Household**:
A reading, not a record. Your Household is you plus every Member who has granted
you something, and it exists only from where you are standing.

NOT AN ENTITY, AND THAT IS THE DECISION. A Household row would bring membership,
administration and who-may-remove-whom, which nobody asked for. Pairwise grants
answer the same question with none of it — at the cost that two Members can see
DIFFERENT Households, because a grant runs one way. That asymmetry is honest
rather than a defect: A watching B's net worth does not entitle B to A's.

HOUSEHOLD RATHER THAN FAMILY, deliberately. The concept is "people whose money is
read together", which includes a flatmate and excludes a cousin. Family carries
the wrong edges and cannot be told it is wrong.
_Avoid_: Family, group, shared account.

**Grant**:
One Member exposing named Accounts to one other Member, for reading only.

READING ONLY, BY DEFINITION rather than by configuration. There is no Grant that
permits an edit; if joint editing is ever wanted it is a different concept and
needs a different word, because it drags in conflict resolution, an audit trail
and a shared categorisation model.

SUMMARIES, NEVER ROWS. A Grant yields totals by Bucket and never Transactions.
Seeing a Member's spending shape is a different act from reading their
transactions, and conflating them is how a finance app becomes a surveillance
tool during a divorce.

ONE WAY, PER ACCOUNT, AND VISIBLE TO BOTH. It names Accounts rather than a whole
financial life, so what is household is a choice rather than an inference; it is
revocable by either side, one Account at a time; and the Member being read can
always see that they are being read. A grant somebody cannot see is not a grant.
_Avoid_: share, link, permission, access — the first is a verb this app already
uses for a joint account, and the rest describe a mechanism rather than an act.
Permission is also taken: it is what a token may do (below), which never reaches
another Member's data at all.

**Joint Account**:
One real account that two Members have each imported. The ordinary case, not the
edge case, and the reason a Household total is not a sum: the same money is in
two scopes. Counted once, with the account named and the Member whose copy was
used stated out loud.
_Avoid_: duplicate — nothing is duplicated, two people are each correctly
reporting the same account.

### Who is calling, and what they may do

The words for the public API, settled in a grilling session before any code
(ADR-0009, ADR-0010, ADR-0011). Most of them exist to keep apart things that the
usual API vocabulary lumps together: a token and the person behind it, a
Permission and a Scope, a preview and a write.

**Service**:
The part of Khipu that does one feature's work, whoever asked. A server action, an
API request, a page and a script asking for the same thing reach the same Service,
which is the whole reason the screen and an agent cannot disagree.
_Avoid_: Controller, handler. Those are the transport that called the Service, and
they are deliberately thin.

**Operation**:
One thing a Service does: record a Transaction, merge two Categories, report net
worth. Every Operation either reads or writes, and every write can be previewed
and is audited. The same name is used for the Operation in the code and in the
API's contract, so there is one name for it everywhere.
_Avoid_: Endpoint, action, command. An endpoint is a URL that leads to an
Operation, an action is the UI's way of calling one, and the two are not
one-to-one.

**Actor**:
Who an Operation was performed by: the reader in the browser, a token, or the
app itself (a sync, a script). Every write records one. NOT THE SAME AS THE
USER. The user is whose data it is, and that never varies between Actors; the
Actor is the instrument, and it is what an audit trail is for.
_Avoid_: Caller, client, principal.

**Personal Access Token**:
A credential the reader creates for something to act as them — an agent, a script,
an MCP server. It is always its creator: no token can act for another user, and
there is no administrator who can make one that does. It carries Permissions and
always expires.
_Avoid_: API key, which suggests a credential for an application rather than for
a person.

**Permission**:
What a token may do, named per resource and per read or write. It narrows what
the reader can do and never widens it, so a token with every Permission is
exactly the reader and no more.

NOT A SCOPE. A Scope is whose data an Operation may touch, and it is the tenancy
boundary; a Permission is which Operations a token may run within it. The two
words were one word in OAuth, and keeping them apart here is what stops a check of
one being read as a check of the other.

NOT A GRANT. A Grant reaches another Member's data; a Permission never leaves the
token holder's own.
_Avoid_: Scope (OAuth's word, kept for the wire field only), role, right.

**Sign-in provider**:
The configured identity provider Khipu trusts to establish who a reader is. It
owns their credentials and sign-in policy; Khipu owns their user and data. Auth0
and a self-hosted OpenID Connect provider can each fill this role.
_Avoid_: Auth0 when the statement applies to any configured provider.

**Sign-in method**:
A way a person proves who they are to Khipu: a passkey, an email code, a Google
login or a password. One person may have several, and adding one never makes a
second Khipu user.
_Avoid_: Login, auth method, account.

**Identity**:
The identity provider's record behind one Sign-in method. A person has one or
more, and every one of them leads to the same Khipu user; two Identities are
joined only when both prove the same email, or when the person joins them while
signed in.
_Avoid_: Account, which already means a bank account; user, which is whose data
it is.

**Session-only**:
An Operation no token may perform, whatever its Permissions: making or revoking
tokens, changing the sign-in's email, password or two-factor, and saving the
credentials of a Connection. A stolen token must not be able to lock its owner
out, mint more of itself, or pass a bank password through a model.

**Staged Import**:
An Import whose Statement has been received and previewed, and not yet applied.
The preview and the commit read the same stored bytes, so what is applied is
exactly what was shown. It expires unapplied after an hour, and the Statement is
deleted with it.
_Avoid_: Draft, pending import — both suggest something the reader edits.

**Withheld**:
A figure Khipu declines to state, together with the reason it declines. Never a
blank, a zero or a `null`, which a reader or an agent would take for a value: the
API marks every figure either known or withheld, and a withheld one names the
condition that would let it be stated.
_Avoid_: Missing, unavailable, null — each says only that something is absent,
which the reader already knows.

### The year, wrapped

Proposed with Khipu Wrapped (`docs/research/wrapped-proposal.md`, ADR-0042).
Settled here first because "cutoff" is already taken by ADR-0040.

**Wrapped**:
A reader's year told as a story of cards, computed once when they press Wrap and
frozen from then on. It is what the year was on the day it was wrapped: a later
import or Rule change restates Cashflow, never a Wrapped year.
_Avoid_: Report, review, summary — each suggests something kept current.

**Wrapped cutoff**:
The day of the year, set once for the instance (`KHIPU_WRAPPED_CUTOFF`, `MM-DD`,
default 22 December), on which a year's Wrapped window ends. Wrapping opens the
day after, so the cutoff's own day is in the story. Always written in full, because ADR-0040's
cutoff is a per-user timestamp for ending sessions.
_Avoid_: Cutoff on its own, deadline, release date.

**Money personality**:
The animal a Wrapped year gives the reader, from three measures the app already
states (the savings rate, how much spending moved month to month, and how much of
what was kept was invested), each against a published yardstick, never against
other readers. Every animal is a compliment. When a measure cannot be taken, the
reader gets the Egg, which says which one.
_Avoid_: Score, rating, type — each reads as a grade.
