# Performance, deferred panels and database pagination

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a short
> stub and a pointer here. Moved because it applies only in a specific
> situation, not on every change; keeping it out of the always-loaded
> `AGENTS.md` trims context without losing the reasoning.

## Performance: three mistakes that have each cost a day

Every one of these shipped, none was visible in a code review, and each was
found only by someone watching a Network tab.

**1. A CLIENT-SIDE POLL MUST BE A ROUTE HANDLER, NEVER A SERVER ACTION.**
A server action's response always carries the re-rendered RSC payload of the
page that called it, because the router may need to update. So polling one
re-renders the entire dashboard every tick — measured at 95.9 kB and roughly a
second, every 1.5 seconds while a sync ran. The dev server never stopped
compiling and every click queued behind it. A route handler returns what it
returns. Actions are for mutations, where re-rendering IS the point.

**2. NEVER ARM A TIMER INSIDE A STATE UPDATER.**
`setThing(prev => { setTimeout(...) })` is exponential, not merely wrong. React
StrictMode invokes updaters twice on purpose to surface impurity, so each tick
arms two timers and each of those arms two more. One session reached 3,254
requests. It works perfectly in production, which is exactly what makes it hard
to find — and why the Playwright suite CANNOT catch it: that suite runs against
a production build. `src/lib/__tests__/react-hazards.test.ts` checks the source
instead. Compute the value, then act on it outside the updater.

**3. `revalidatePath` IN AN ACTION BLOCKS THAT ACTION'S REPLY.**
Every route here is `force-dynamic`, so there is no cached payload to
invalidate and the call can only cost. What it does is force a re-render that
ships inside the action's own response — so the caller waits for the whole
dashboard to recompute before it hears that its write succeeded. Removing it
from one save took 1,318ms to 63ms. Pair a mutation with `useRefresh()` on the
client instead: same work, off the critical path.

**And the meta-lesson, which cost the most.** Three separate times a slow save
was diagnosed by measuring the save. The save was never slow — 64ms in
production, 5ms in the action. The cost was a poller multiplying in the
background, and no measurement of the thing being complained about could ever
have shown it. **When a page feels slow, measure the PAGE, not the interaction:
open the Network tab and look at what is being requested when nobody is doing
anything.**

## A page that mounts one panel must not await five

**A reading that lives in the URL hash is chosen in the BROWSER, so a page that
awaits every reading's data has already paid for the four nobody opened.**

`/settings` cost 350 ms against 6 ms for `/account` and 8 ms for `/import`,
measured on the real database in a production build — within a few milliseconds
of `/portfolio`, which analyses a decade of returns, and the production host is
5.7× slower per thread. None of it was configuration: a walk of 150 rules over
10,000 transactions for a badge (202 ms), an instrument table nobody had asked
for (59 ms), and the whole read model built to fill a disclosure that starts
closed.

The screen was already correct, which is what made this invisible.
`SettingsShell` mounts one panel and the browser suite asserts it. The page
function simply awaited everything before the browser said which.

- **The panel's own MOUNT is the decision the server cannot make.** A hash never
  leaves the browser, so a component that exists only when its reading is open
  is the one place that knows. `RulesPanel` and `MarketDataCard` fetch what only
  they show.
- **Through a ROUTE HANDLER, never a server action** — the reason above about a
  poll applies unchanged and harder: an action's reply carries the re-rendered
  RSC payload of the calling page, so it would re-render the page to fetch the
  figure that page stopped computing. Nothing about that rule permits a handler
  to WRITE; `/internal/prices/refresh` and `/internal/sources/refresh` are still the only
  two that do.
- **A HINT IS NOT DEFERRABLE.** The figure beside a panel heading has to be
  right for whichever reading turns out to be active, so the page computes all
  of them. Fix the READ instead: "123/125 matched" was counted over a table that
  cost 24 ms and is now counted over the instrument rows, at about one.
- **Three states, said apart.** A deferred figure can be on its way, absent, or
  unfetchable, and a blank where a warning would go reads as "nothing is wrong".
  Same rule as § A FIGURE THAT IS NOT THERE: the reason names the condition.
- **And the guard is on the SOURCE**, in `settings-cost.test.ts`, because a
  rendered page cannot show what it declined to compute and a timing assertion
  on a laptop is a flake. `smoke.spec.ts` asserts the other half — that opening
  Preferences issues no request for rule drift, and that opening the rules panel
  does.

**The batch read that replaces a loop is not automatically the fast one.**
`listSecurities` asked for a last close and a day count per instrument — 248
statements, the shape khipu-private#189 records. The obvious replacement, a `row_number()`
window partitioned by symbol, is one statement and takes **296 ms** over 202,307
closes because it ranks every row; a `GROUP BY` for the key joined back for the
row takes **21 ms**, because both halves walk the primary key. Measure the
replacement, or the regression ships wearing a batch read's signature.

## A paginated table is paginated by the DATABASE

**If a table's row count grows with imported data, its pages come from SQL.**
Not from an array in the browser that the component slices.

This shipped the wrong way round and the failure was invisible. The transactions
page read the most recent 2,000 rows, serialised all of them into the document
and filtered them in the browser. On a large database that is 2,000 of 10,000:
**80% of the history was not slow to reach, it was absent.** The tab labelled
"all 2000" read as a total when it was a cap, and the uncategorised badge said 67
because it counted only what was inside the window — the true figure was 1,635.
Someone was told they had nearly finished categorising with 24× the work left.

The rule in practice:

- **One WHERE clause**, used by both the `COUNT` and the page query, so the count
  and the list can never disagree. They did: the browser filter did not know
  about splits, so every split payment sat in the uncategorised list for ever.
- **The filter lives in the URL.** A view is then a link, survives a reload, and
  comes back with the back button.
- **The count shown is the server's**, never `rows.length`. A page cannot
  honestly describe how many things it is one page of.
- **Clamp the page** against the real page count, so `?page=999999` lands
  somewhere real instead of on a convincing empty list.
- **`DataTable`'s `server` prop** does this — same controls, the caller answers
  them. In server mode it turns off its own search and sorting, because
  searching fifty rows while looking like it searched twelve thousand is the
  confidently-wrong shape this project exists to avoid.

**Which tables this applies to is decided by GROWTH, not by size today.**
Measured on a real database:

**Ask what makes ONE ROW, not how big the underlying table is.** This audit was
wrong the first time for exactly that reason: it listed Dividends as unbounded
because the database holds 276 dividend payments, when the table renders one row
per PAYER — 116 of them, and another 276 payments from the same holdings would
add none. The row count and the table it comes from are different questions.

| Table | Rows | One row is | Paged by |
|---|---|---|---|
| Transactions | 10,000 | a transaction — **grows with every import** | **server** |
| Cashflow months | 57 | a month — **grows by twelve a year** | **server** (`?month=`) |
| Dividend payers | 116 | an instrument that has ever paid | client, bounded |
| Securities | 120 | an instrument held | client, bounded |
| Rules | 150 | a rule you wrote | client, bounded |
| Holdings | 23 | a position | client, bounded |
| Imports | 12 | an import run | client, grows slowly |

Everything but the first is bounded by human effort — instruments bought, rules
written — and none of them runs away. Anything bounded by how long you have
banked does, and that is the test.

**Dividend PAYMENTS are the unbounded set here (276 and climbing) and are not in
a table at all** — only the per-payer aggregate is. If they ever get a list of
their own, it needs the server treatment from the start.

**DISPOSALS ARE THE SECOND SET OF THAT SHAPE, and the same rule applies before
the first row is rendered.** `lots.ts` computes one per sale — a few hundred for a long history, and one
more with every disposal. A row is a sale, so the count
grows with the history and not with anybody's effort. Any screen that lists them
is paged by the DATABASE from the start, and the count it prints is the server's.
This is written down before that screen exists because the transactions page
shipped the wrong way round and 80% of the history was unreachable behind a tab
labelled "all 2000".

### It is not only tables

Cashflow had the same defect with no table in sight. It received all 57 months
and picked one with `useState`: **81.2 kB of a 90.3 kB read model, ninety per
cent of it, to render 1.8 kB of figures.** Net worth shipped the same 57 months
to compute one committed-spend figure; Portfolio, Subscriptions, Goals and
Property carried them without reading them at all.

Be precise about the severity, because it is not the transactions bug. Nothing
was unreachable and the picker was instant — this was waste, not wrongness. It
still had to go, on the growth test: a period is a month, and months accrue with
time rather than with effort.

Two things worth copying from the fix:

- **The query was not the problem and was not split.** The rollup costs 24.5 ms
  for 57 months and 23.6 ms for one — the cost is aggregating transactions, not
  returning rows. Filtering per month would have bought a millisecond and forked
  the `coversSources` shadowing logic into two implementations. There is still
  one rollup, memoised per request; `monthIndex`, `periodFor` and
  `recentPeriods` are three views of it. **Measure before you split.**
- **A read model that everyone calls will be sized by its greediest caller.**
  `getFinanceData` handed all 57 months to six pages because one page wanted a
  picker. It now takes a window, and the page that wants none passes zero.

## A list the API serves is walked by a KEYSET cursor (khipu-private#243)

The screen pages by number and the API by cursor, over ONE SQL file: a client
walking a list while a sync inserts rows must not see a row twice or miss one,
which an `OFFSET` cannot promise. `src/lib/pagination/cursor.ts` is the shared
mechanism (peek row, opaque cursor bound to a fingerprint of its filter, `limit`
with a hard maximum) and `src/services/transactions.ts` is the worked example.
The keyset orders by a stable unique key with the id last; a NULLABLE key column
is `coalesce`d on both sides of the comparison, because NULLs sort first on
SQLite and last on Postgres. Count and totals come from the same clause in SQL.
