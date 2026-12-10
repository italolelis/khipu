# 38. Sources is where data gets in, and a Rule lives beside the queue it empties

Date: 2026-12-10

Status: Accepted. Settled in a grilling session after a UI and information
architecture audit, run with a production build on the demo household. Supersedes
ADR-0001's placement of Accounts (in the Money group) and of Import (its own row
above the groups). Amends ADR-0030: Transactions gains a third tab, Portfolio's
readings past the fourth go behind "More", Cashflow's readings become tabs, and
the rail shows two counts. Not yet implemented; the tests, `docs/agents/navigation.md`
and `AGENTS.md` will describe the built state.

## Context

Answering "is my data current?" took four places. Import held the files, Settings →
Connections the bank and broker credentials, Settings → Providers the bank
application a bank connection depends on, and Accounts the "last activity" column
its own subtitle calls "the column to watch". A bank could only be connected by
leaving the page that offers it for Providers and coming back.

Meanwhile two sections drew the same table. `/accounts` and Net worth both list
every account, grouped, with a balance. Accounts sat under Money, although every
figure it reports is a stock rather than a monthly flow, and its two columns that
appear nowhere else (how an account updates, and its latest day) are exactly what
the first question needs. `GLOSSARY.md` already names the thing those columns
describe: a **Source** is an institution, reached by one or more **Routes**.

Categories and rules sat in Settings, which ADR-0001 reserves for configuration. A
Rule is how the Review queue gets emptied, and the queue is in Transactions, so
finishing the one job meant leaving it for another section.

## Decision

**Sources is one destination, above the groups, where Import was.** `/sources`
lists each Source with its accounts, each account's Route (a file, a sync, by hand)
and its latest day. Its readings are tabs at their own routes, per ADR-0030:
`/sources` (the Sources), `/sources/import` (upload a Statement, and the import
history), `/sources/connections` (what Settings → Connections held, with the
Providers step a bank needs inline where it is needed). It leads with its figure,
the oldest data ("bunq crypto, 30 days"), or "All current" with the latest day.
`/accounts` and `/import` redirect. The balance column leaves: Net worth draws it.

**Categories and rules is a Transactions tab**, `/transactions/rules`, beside All
and Review. Settings keeps Providers, Financial profile (which ADR-0033 keeps
there, since several pages read it) and Preferences, and moves behind the avatar
with Account, so the rail lists only places that show the reader's money.

**Two counts on the rail, and only while they are not zero.** Transactions shows
the Review queue, and Sources shows how many are stale. Both clear when the reader
acts, which is the pattern `docs/concepts/design.md` § 1 allows; Insights stays
without one, which keeps the refusal of a persistent badge that means nothing.

**Readings, as tabs at routes:**

- **Portfolio** shows four tabs (Allocation, Positions, Returns, Income) and puts
  Today, By month, Crypto and Realised behind "More". Every reading keeps its route.
- **Cashflow** becomes Month (`/cashflow`), Trend and Committed. Month opens on the
  last closed month, with the month in progress as one line of pace, because a
  page that opens on a month ten days old reports a savings rate of nothing in red
  every time the calendar turns. Committed carries the "already committed" figures
  with the scope named on each.

**On a phone, the groups are a bottom bar**: Overview, Money, Wealth, Plan and
Insights. A group opens a sheet of its sections; a section's tabs stay the strip
under its title. Sources is a status link in the top bar ("Data current", "1
stale"), and Settings sits behind the avatar.

## Considered options

- **Fold Accounts into Net worth as a tab.** It removes the duplicate table but
  leaves "how does this account update" on a page about value, and the four places
  to answer freshness stay four.
- **Keep Categories and rules in Settings as configuration.** A Rule changes how
  every past month is filed; it is work on Transactions, read and written beside
  them, not a preference.
- **Menus in a top bar instead of a rail.** It gives the content about 220px back,
  but every section costs a click to reach, and fifteen destinations earn a rail.

## Consequences

- `NAV_GROUPS`, `SUB_NAVS` and the redirects in `lib/navigation.ts` change, and the
  page-contract loop's `PAGES` gains the new tab routes.
- The command palette drawn in the mocks is not part of this decision; it is
  tracked as its own issue, because a search box that does nothing is a claim the
  app cannot keep.
