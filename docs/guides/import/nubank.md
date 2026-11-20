# Nubank (Brazil)

**Route:** export a file · **Format:** OFX (preferred) or CSV · **Where:** the Nubank app

Nubank is app-only. Personal accounts have no web login, and there's no API, so the app export is the only route. The app is in Portuguese; the labels below are the ones it shows.

## Steps

1. Open the **Nubank app** and go into your **account** (*conta*).
2. On the account screen, **swipe left through the row of action buttons**.
3. Tap **Exportar extrato** (*export statement*).
4. Choose the **month**.
5. Tap export. Nubank **emails** you the statement.

Exports go **one month at a time**. For a longer history, export each month.

## Then, in Khipu

The email contains more than one file. **Upload the `.ofx` file.** It carries the currency, the closing balance and a stable ID for every transaction, so re-uploading an overlapping month is completely safe. The CSV works too, but the OFX is better.

## Things that trip people up

- **If you upload the CSV, don't rename it.** The CSV doesn't say which account it's for, so Khipu reads the account number from the filename (`NU_11122233_01JUN2026_30JUN2026.csv`). The OFX carries the account number inside the file, which is one more reason to prefer it.
- **This is your account, not your credit card.** The card's invoice, the *fatura*, is a separate export that Khipu doesn't read yet. Upload only the account statement.
- **Check your email, including spam.** The file doesn't download in the app; it arrives by email.
