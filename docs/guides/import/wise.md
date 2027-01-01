# Wise

**Route:** export a file · **Format:** CSV · **Where:** wise.com or the Wise app

> **Read this first. There are two exports and the obvious one is wrong.**
>
> Your **Transactions** page has a download button, but it gives you a *list of transfers*. That isn't what Khipu reads. Khipu needs a **statement**, which lives under **Statements and reports**. If an upload is rejected or comes in empty, this is almost always why.

Wise has no other way in. Its API stopped supplying statements for personal accounts, so the file is the only route.

## Steps (website)

1. Go to **wise.com** and log in.
2. Click **your initials** in the top corner.
3. Choose **Statements and reports**.
4. Choose **Statements**.
5. Click **Create a statement**.
6. **Select every currency balance you have**, even the ones that are empty.
7. Choose the period. Wise allows **up to 365 days per statement**, so for more history, make one statement per year.
8. Choose **CSV** as the format.
9. Wise asks for your password to confirm. Then download.

The app has the same path: your initials → **Statements and reports** → **Statements** → **Create a statement**.

## Then, in Khipu

Open **Accounts → Import** and drop in **every file you got, one per currency.** If Wise gave you a `.zip`, unzip it first and upload the CSV files inside.

**Upload the empty ones too.** A balance with no transactions in the period still says what that balance holds. Leave it out, and Khipu won't know the balance exists or that it's at zero.

## Things that trip people up

- **Don't rename the files.** A file is called something like `statement_10000001_EUR_2026-07-01_2026-07-31.csv`. Nothing inside it says which balance it is; the **filename** does. Rename it and Khipu can't tell your euro balance from your dollar one.
- **One file per currency.** Each currency balance (EUR, USD, GBP…) and each jar is its own statement, so five balances means five files.
- **Overlaps are safe.** Re-uploading last month alongside this month won't double anything.

## What Khipu does with it

Each currency balance becomes an account, with its closing balance. Money moved between your own Wise balances, such as a conversion from EUR to USD, is marked as an internal transfer, so it isn't counted as spending on one side and income on the other.

When you pay out of a balance in another currency, by card abroad or by sending money to an account in that currency, the amount and currency you paid in are kept beside the amount that left your balance. Money converted into a balance doesn't get one, because the statement only gives the amount that arrived.
