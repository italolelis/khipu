# Degiro amounts shown without their cents — research

**Verdict: the import is right and the screen is wrong.** A Degiro cell
`"4,27"` is parsed to `4.27` and stored as `4.27`. The transactions table then
prints it with `money()`, which rounds to whole units by default, so the reader
sees `$4`. Nothing is lost in the CSV reader, the column mapping, the importer
or storage.

All figures, names and dates below are invented. The counts come from the real
database and say how much is affected; they are not amounts.

## Root cause

`src/lib/format.ts:7-14`:

```ts
export function money(n: number, currency = "EUR", opts: { decimals?: boolean } = {}) {
  return new Intl.NumberFormat(LOCALE, {
    style: "currency", currency,
    minimumFractionDigits: opts.decimals ? 2 : 0,
    maximumFractionDigits: opts.decimals ? 2 : 0,
  }).format(n);
}
```

Whole units are the **default**, and decimals have to be asked for.
`src/components/transactions/TransactionTable.tsx:336` renders each row's
amount as `money(r.amount, r.currency)`, without asking. The footer total at
`TransactionTable.tsx:375` does the same.

Whole units are fine for an aggregate (net worth, a month's spend). They are
wrong for one transaction, where the cents are the record. The worst case is
any amount under 0.50 in absolute value: it prints as `$0` or `-$0`. A
withholding-tax line of `-0,38` reads as a zero-value row.

## Evidence chain

| Stage | Where | Invented example | Result |
|---|---|---|---|
| CSV bytes | Degiro export | `…,Kupon,,USD,"4,27",USD,"4,27",` | The amount is **double-quoted**, as RFC 4180 §2.6 requires for a field containing the delimiter. The real files have no tabs, no CR and no BOM (checked byte-wise). |
| Cells | `readCells`, `degiro.ts:93-117` | `c[7]="USD"`, `c[8]="4,27"` | A quoted comma stays in the cell (`degiro.ts:98-102`). `.trim()` on every cell (`degiro.ts:104,107`) removes a trailing tab or space. |
| Column map | `parseAccountStatement`, `degiro.ts:276-279` | `ccy=c[7]`, `change=figure(c[8])`, `balCcy=c[9]`, `balance=figure(c[10])` | Matches the header `…,FX,Change,,Balance,,Order Id`, where index 7 is the currency and index 8 is the unnamed amount column. |
| Number | `figure`, `degiro.ts:127,132-136` | `4.27` | Strict regex, then `.`→`` and `,`→`.`. |
| Raw transaction | `degiro.ts:358` | `amount: 4.27` | |
| Stored | `transactions.amount REAL` | `4.27` | Real DB, read-only: the Degiro cash and depot rows keep their fractional parts. |
| Rendered | `TransactionTable.tsx:336` → `format.ts:7` | **`$4`** | Fractional part dropped at display. |

A scratch reproduction, outside the repo, calls `degiroAdapter.parse` on a
one-row invented Account Statement:

```
quoted "4,27"           stored 4.27 | money()  → $4 | money(…, {decimals:true}) → $4.27
quoted "4,27" + \t      stored 4.27 | money()  → $4 | {decimals:true}          → $4.27
money(-0.38, "USD")     → -$0
```

## What is affected

The fault is in the display, so it affects **every source**, not only Degiro.
Degiro shows it most, because its rows are dividends, withheld tax and fees
measured in cents.

| Surface | Line | Affected |
|---|---|---|
| Transactions table: row amount | `TransactionTable.tsx:336` | yes (this report) |
| Transactions table: footer total | `TransactionTable.tsx:375` | yes, but less important for a sum |
| Split dialog: the row being split | `SplitDialog.tsx:107` | yes: "the parts must add up to it", against a rounded figure |
| Dividends: per-payer amounts in the calendar tooltip | `Dividends.tsx:78` | yes, small payments read as `€0` |

Per Degiro statement and column:

- **Account Statement**: Change (amount) and Balance are both parsed and stored
  correctly. Only the display rounds them.
- **Transactions Statement**: quantity, price, Value EUR, AutoFX fee, fee and
  Total are parsed correctly (`readFill`, `degiro.ts:451-472`). Rows are stored
  to cent precision. Only the display rounds them.

Checked against the real database, read-only: almost every stored row
carries cents, so nearly every amount on the transactions screen was rounded,
and every row under 0.50 read as zero. It is not Degiro-specific.

## Ruled out

- **An unquoted comma splitting the cell.** The real files quote every number.
  If one were not quoted, the row would have 13+ cells and every later column
  would shift. In the scratch test, an unquoted `4,27` put the balance into the
  Order Id slot, and the row was silently skipped as an order.
  `parseAccountStatement` never checks a row's width; only `detect`/`shapeOf`
  does (`degiro.ts:165`). This is a separate, latent gap, and not this bug.
- **Trailing tab or whitespace.** `.trim()` removes it. The real files contain
  no tab bytes. The "tab" in the report most likely came from copying out of the
  rendered table.
- **BOM, CRLF.** The BOM is stripped at `degiro.ts:96`. CR is handled at
  `degiro.ts:105-106`. Neither is present in the real files.
- **The shared `num()` helper.** The Degiro adapter does not use it
  (`degiro.ts:42-45`).

## Recommended fix

Render a single transaction's amount to its currency's minor unit. Do not
change `money()`'s default: dozens of aggregate call sites depend on whole
units, and changing it would reflow every hero and stat.

1. `TransactionTable.tsx:336`: `money(r.amount, r.currency, { decimals: true })`.
2. Apply the same change to `SplitDialog.tsx:107` and `SplitDialog.tsx:154`,
   where the parts are matched against the whole to the cent.
3. Optionally apply it to the footer total at `TransactionTable.tsx:375` and the
   dividend tooltip at `Dividends.tsx:78`. These are product calls rather than
   correctness ones.

`decimals: true` fixes 2 digits. JPY (0) and BHD/KWD (3) would want
`Intl.NumberFormat(…).resolvedOptions()` defaults instead. None is in the data
today, so this is a follow-up, not part of the fix.

## The failing test to write first

In `src/components/__tests__/transactions-subtree.test.tsx`, or a sibling file
that uses the same `render`/`row()` helpers:

```tsx
test("A ROW'S AMOUNT KEEPS ITS CENTS — a 4,27 coupon is not $4", () => {
  const html = draw({ rows: [row({ id: 9, amount: 4.27, currency: "USD" }),
                             row({ id: 10, amount: -0.38, currency: "USD" })] });
  const body = text(element(html, "<tbody") ?? "");
  assert.match(body, /\$4\.27/);
  assert.match(body, /-\$0\.38/);
  assert.doesNotMatch(body, /-\$0(?![.\d])/, "a sub-unit amount rendered as zero");
});
```

This test fails today: the row renders `$4`. The adapter does not need a new
test for this bug, because `figure("4,27") === 4.27` already holds. It is worth
adding one for the width gap above: an Account Statement row with 13 cells
should be warned about, not imported or skipped silently.
