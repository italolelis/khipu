# Property spec — acceptance checklist

Against issue khipu-private#1, 81 user stories. Run after any change to `lib/property`,
`lib/planning` or the property screens.

Three markers:

- **auto** — a test or the audit script asserts it. You do not need to look.
- **look** — only a human can judge it. Listed in the walkthrough below.
- **GAP** — not delivered. Named, with what is missing.

---

## Gaps found

### 31 — the holding-period milestone is never shown  ❗

> As an owner (in Germany, say), I want the Holding period milestone with the days
> remaining, counted from the notarised contract.

`holdingMilestone` is implemented in `lib/property`, returns `{ label, localName,
on, daysAway, reached, note }`, and is covered by `property-packs.test.ts`.
**No view or component calls it.** `grep -rn holdingMilestone src/` outside tests
returns only its own definition.

For a German purchase this is the Spekulationsfrist: sell inside ten years of the
notarised contract and the gain is taxable and depreciation is clawed back. It is
knowable from the day of purchase and it is not on the screen.

Story 32 ("a country with no holding period says nothing") passes only because
nothing is said for any country.

### 27 — a property with no rate is named on the LIST, not the DETAIL

`Property.tsx` names an unconvertible property beside the portfolio total.
`PropertyDetail.tsx` names costs, instalments and loans whose currency differs
from the property's, but not the property itself. Minor, and arguably correct —
the detail page's own figures are all in the property's currency.

### Not in the spec, still missing

Condominium and service charges have no Cost kind. They are recurring and
private, so `property-tax` is wrong for them and `other` would file them as
acquisition. See the note on khipu-private#16.

---

## Machine-checked

Run: `env -u NODE_ENV KHIPU_DB=.tmp/audit.db npx tsx .tmp/audit.ts`
(after `VACUUM INTO` a copy of the real database).

| Stories | What is asserted |
| --- | --- |
| 1, 2 | Four fields create a Property |
| 3, 4 | DE offers named regions; GB offers none |
| 5, 6 | Cost kinds identical everywhere; DE labels are local |
| 7, 8, 10 | Suggestions priced, prefill only, degressive scales are ranges |
| 14 | Status is derived, never chosen |
| 17, 18 | Committed vs Incurred; an unpaid cost requires a due date |
| 19, 21 | At cost counts only Incurred Acquisition — financing excluded |
| 32 | A country with no holding period says nothing |
| 36, 41 | Proposals against an existing property; detecting writes nothing |
| 37, 38, 40 | Statutory word matches; no pack means none; the match is named |
| 39, 46 | The indexed series is detected, with its implied rate |
| 60 | Every forecast line names its source and row |
| 66 | An unconvertible charge is named rather than dropped |
| 72, 78 | Model AND index estimates refused as asset values |

Covered by the 472 unit tests rather than the audit script: 9, 11, 12, 13, 15,
16, 20, 22, 23, 42, 43, 44, 45, 47–56, 57–59, 61–65, 70, 71, 74, 81.

---

## Walkthrough — the ones only you can judge

Fifteen minutes. Use a copy, not the real database:

```
npx tsx -e 'import D from "better-sqlite3"; new D("data/khipu.db",{readonly:true}).exec("VACUUM INTO \".tmp/check.db\"")'
AUTH0_DOMAIN= AUTH0_CLIENT_ID= AUTH0_CLIENT_SECRET= AUTH0_M2M_CLIENT_ID= AUTH0_M2M_CLIENT_SECRET= KHIPU_DB=.tmp/check.db npm run dev
```

### The screen — stories 24–29, 33–35

1. Open `/property`. One figure at the top, and it says whether it is at cost or
   a valuation. No more than four stat tiles.
2. Open a property. Same again. Every caveat is **below** the figure, never above.
3. A property with a loan: the amortisation schedule is reachable but is not the
   first thing you see, and is summarised by year rather than 360 rows.
4. Record two valuations that disagree. Both are listed, with who, when and on
   what basis. The disagreement is visible.

### Detection — stories 36–46

5. On a property, find "Charges that look like costs of this property". A
   Grunderwerbsteuer (a five-figure euro amount) should be there, naming the word it matched.
6. Dismiss one. Reload. It stays gone. Press "Dismissed (n)" then "Bring back" —
   it returns.
7. Record one. It disappears from the proposals and appears in Costs.
8. Find "Runs of payments that look like an instalment plan". The
   developer-instalment series should be first, rising by a small, steady percentage
   each month, with the
   balloon payment named as excluded.

### The forecast — stories 57–66

9. Open `/cashflow`. The committed figure names its sources. Nothing in it has
   happened yet.
10. Add a Committed cost due next month. It appears. Mark it paid. It leaves.
11. Add one dated last month. It does **not** enter the forecast, and it appears
    on the property with its age in days.

### Valuation — stories 67–81

12. On a property, the Assist states what pressing it sends and what it saves,
    **before** you press it. The address box is off by default.
13. Press it. Check the answer carries a basis, a link and a confidence, that the
    link's visible text is a bare host, and that the model and cost are shown.
    *(Costs about $0.02.)*
14. Record it. Confirm the property is still carried **at cost** and the estimate
    is listed as a model estimate.
15. Try to choose the model estimate as the asset value. It must refuse, in a
    sentence you can read.

### Claiming — stories 47–56

16. On a property, note "N transactions claimed by this property".
17. Open `/subscriptions` and confirm none of the claimed charges is offered as a
    recurring commitment.
18. Delete a cost that claimed a transaction. The transaction returns to ordinary
    spending with no second action.
