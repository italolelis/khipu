# 49. One list of names, shared by the web and the phone

Date: 2027-01-01

Status: Accepted. Agreed with the project owner. Revises the labels in
[ADR-0038](0038-sources-is-where-data-gets-in-and-a-rule-lives-beside-its-queue.md) and
[ADR-0048](0048-one-question-one-figure-one-picture.md), and no behaviour in either.

## Context

The web and the iPhone app had grown different words for the same things, and some of the web's
own did not hold. A name had to pass two questions: would somebody understand it without the
glossary, and does it mean one thing in the app?

"Equity" meant an employer's shares, a kind of fund and the paid-off part of a home. "Sources"
is where people look for their accounts. "To sort" reads as changing an order on a page that is
a list. "Committed" was a tab although the glossary said never to use it bare.

## Decision

| Was | Is | Code, route and API |
|---|---|---|
| Equity (the section) | Employee equity | `equity` |
| Sources | Accounts | `sources` |
| Account (who you are) | Profile | `account` |
| To sort, Not sorted yet | To categorise, Not categorised yet | `review`, `getNeedsReview` |
| Cashflow's Committed | Upcoming | `committed`, `getCommitmentForecast` |
| Portfolio's Income | Dividends | `income`, `getDividends` |
| Portfolio's Realised | Realised gains | `realised`, `getRealisedGains` |
| stale | out of date | `stale` |
| Fixed (money that moved) | Fixed costs | `fixed` |

**Only words on screen change.** Routes, API fields, Permissions and MCP tool names stay, so no
link, token or client breaks.

**"Filed" stays for who chose a Category** ("Filed by you"), which is a different fact from a
Transaction still waiting for one.

**Cords keeps its name.** It is the picture the app is named after.

**The iPhone app follows this list**, and a new name is decided here first.

## Consequences

- The desktop sidebar says "1 old" and its tooltip "1 out of date": the full words cut
  "Accounts" to "Acco…" in a 216px row.
- The glossary's Source is still an institution. A reader sees it as the heading over that
  institution's accounts.
- "Accounts" and "Profile" are two rows apart in meaning, where "Accounts" beside "Account"
  would have been one letter.
