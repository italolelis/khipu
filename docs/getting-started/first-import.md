# Your first import

Khipu reads your accounts in one of two ways, depending on what each institution
allows:

- **Connect.** You paste a read-only key once, in **Accounts → Connections**, and
  Khipu fetches new rows whenever you press Sync. Credentials are verified before they are saved, encrypted
  at rest, and never sent back to the browser.
- **Import a file.** You download a statement from your bank and drop it on
  **Accounts → Import**. Khipu works out which institution it came from.

Use a connection wherever one exists; use files where it does not, which for most
banks is the only choice. [Supported institutions](../../README.md#supported-banks-and-brokers)
and a step-by-step guide for each, in the institution's own wording, are in
[the import guides](../guides/README.md).

## A good first hour

1. **Set your profile.** Settings, Profile: your reporting currency (everything is
   converted into it, at the rate on the date of each valuation, never today's),
   your tax residence, and how numbers and dates are shown. Leave tax residence
   unset if you are unsure: with no country, Khipu says nothing about tax, which is
   deliberate, because a guessed country produces confident advice about allowances
   you do not have.
2. **Import one account**, the one you spend from, with the longest history the
   institution allows. A longer history means better trends, budgets and, for
   investments, a true cost basis.
3. **Read the report under Accounts → Import.** It lists every row Khipu skipped and why. A
   skipped row is never dropped quietly.
4. **Look at Transactions.** Most rows are uncategorised at first. Add a rule for a
   merchant you recognise; it re-files every past month by it. A rule matches
   identically forever, which is why Khipu uses rules and not a model to categorise.
5. **Add the rest**: your savings, card, broker, crypto.

## Three things that surprise people

- **Importing the same period twice is safe.** Every row carries a stable id, and
  re-importing an overlapping file cannot double-count. When in doubt, choose a longer
  period.
- **Your own transfers are not spending.** A payment from one of your accounts to
  another is paired and left out of spending. If an institution is not imported, tell
  Khipu your IBAN there (`OWN_IBANS`, see [the environment reference](../reference/environment.md))
  so the same money is not counted twice.
- **A figure may be missing, and the reason will be on the page.** A return needs
  every position priced and the trade history behind it; a savings rate needs income.
  Where Khipu cannot defend a number it shows a dash and the reason.

## AI is optional

Every feature that sends something to a model is opt-in, and Settings shows the
exact text of a request before you run one. Nothing needs it: the figures are
computed in plain code.
