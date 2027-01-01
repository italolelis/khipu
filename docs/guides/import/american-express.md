# American Express

**Route:** export a file · **Format:** CSV · **Where:** americanexpress.com, in a browser (not the app)

These steps are for the German site, where the labels are in German.

## Steps

1. Go to **americanexpress.com** and log in to your **Online-Konto** (*online account*).
2. Open **Umsätze** (*transactions*).
3. Choose the period you want. Pick the longest one available.
4. Choose to download, and pick **CSV** as the format.

## Then, in Khipu

Open **Accounts → Import** and drop the file in.

## Things that trip people up

- **It only works on the website.** The Amex app doesn't export transactions.
- **Don't open it in Excel first.** Saving from Excel rewrites the file, and it can't be read afterwards. Upload it exactly as it downloaded.
- **Choose CSV, not PDF.** The PDF statement is for reading. Khipu can only import the CSV.

## What Khipu does with it

Card charges are spending and refunds are refunds. The payment from your bank that settles the card each month would otherwise show up twice: as money leaving your bank, and again as a payment arriving on the card. Khipu matches the two and counts it once.
