# ING (Germany)

**Route:** export a file · **Format:** CSV · **Where:** ing.de, in a browser (not the app)

ING's banking is in German. The steps below use the German labels you'll actually see, with the English meaning alongside.

## Steps

1. Go to **ing.de** and log in to **Banking**.
2. Open the account you want, e.g. your **Girokonto** (current account) or **Extra-Konto** (savings).
3. Go to **Umsätze**, which means *transactions*.
4. **Scroll to the very bottom** of the transaction list. The export button is at the end of the list, not at the top.
5. Click **Exportieren** (*export*) and save the CSV file.

Before exporting, widen the date range as far back as ING allows. A longer history gives Khipu more to work with, and a later export that overlaps this one is safe.

Repeat for each account. A Girokonto and an Extra-Konto are separate exports.

## Then, in Khipu

Open **Accounts → Import** and drop the file in.

## Things that trip people up

- **Don't open it in Excel first.** ING's file isn't standard: it uses an older character encoding (Windows-1252), semicolons as separators, and a block of account details before the actual columns. Excel "fixes" all of that when you save, and the result can't be read. Upload the file exactly as it downloaded. If you want to look at it, open a copy.
- **The export button is at the bottom.** If you can't find it, you haven't scrolled far enough.
- **Use a browser on a computer.** These steps are for web banking, which is where the export has been confirmed to work. The *Banking to go* app may differ.

## What Khipu does with it

ING's export includes the balance after every transaction, so Khipu rebuilds your account's balance over time as well as the transactions themselves.
