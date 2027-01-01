# bunq crypto

**Route:** export a file · **Format:** CSV · **Where:** the bunq app

Your **bunq bank accounts** come in through the [bunq connection](bunq.md). Your **crypto** doesn't: bunq's API doesn't include it, so it needs its own export.

## Steps

1. Open the **bunq app**.
2. Open your **crypto** account.
3. Export the statement as **CSV**.

## Then, in Khipu

Open **Accounts → Import** and drop the file in.

## What Khipu does with it

When you buy crypto in bunq, the money leaving your bank account already shows up through the bunq connection, as an ordinary payment. The export doesn't add that payment a second time. It adds what the bank feed is missing: **which coin, how much, and at what price**. So a €800 Bitcoin purchase is recorded once, as an investment rather than spending, with the amount of Bitcoin it bought.

## Not supported yet

So far Khipu reads **buy** rows. If your export contains sells or swaps, those rows are skipped and listed under Accounts → Import, so you can see what was left out. Nothing is silently guessed.
