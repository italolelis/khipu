# Kraken

**Route:** connect · **Where:** Kraken Pro, then Khipu's **Settings → Connections**

Connect once and Khipu fetches your coins, your cash on Kraken, and every trade, deposit and withdrawal. The key you create can only **read**: it can't trade or withdraw.

## Steps

1. Log in to **Kraken Pro**.
2. Go to **Settings → API** and choose **Create API key**.
3. Tick **only these two** permissions:
   - **Funds permissions – Query**
   - **Data – Query ledger entries**

   Leave everything else unticked, especially anything that can **trade** or **withdraw**. Khipu doesn't need it.
4. Create the key. Kraken shows you an **API key** and a **private key**. The private key is shown **only once**, so copy it now. It ends in `==`.
5. In Khipu, open **Settings → Connections**, find **Kraken**, click **Connect**, and paste the **API key** and the **Private key**.
6. Click **Test**. It checks that both permissions are there.

## Things that trip people up

- **"The key is missing a permission."** One of the two boxes in step 3 wasn't ticked. Tick it on the key in Kraken, or create a new key with both, and paste that in.
- **"Kraken did not accept the key and secret."** Usually the private key was cut short while copying. Copy it again in full.
- **The first sync can take a few minutes.** Kraken limits how fast your history can be read, and Khipu reads all of it every time, so that what each coin cost you is always complete.

## What Khipu does with it

- Your **coins** appear in Portfolio, with what you paid for them.
- Your **cash on Kraken** (euros you deposited but haven't spent) appears as an account. If you've spent it all, that account reads €0, which is correct; the coins are counted separately.
- **Deposits from your bank** are recognised as transfers, so the money leaving your bank isn't counted as spending.
- Coins that **earn** or are **staked** are counted as the same coin. ETH in Earn isn't a second ETH.
- **Staking rewards** are recorded at what they were worth on the day they arrived, using Kraken's closing price for that day. That becomes what they cost you. They count as return on your investment, not as money you put in. A reward from today is picked up on tomorrow's sync, once the day's closing price is known.

## Not supported yet

Coins bought with the Kraken **app's** instant *Buy* or *Convert* (rather than on Kraken Pro) are counted in your balance, but Khipu doesn't know what you paid for them yet, so they show no cost. Trades made on **Kraken Pro** are fully supported.
