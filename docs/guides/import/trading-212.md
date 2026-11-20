# Trading 212

**Route:** connect · **Where:** the Trading 212 app, then Khipu's **Settings → Connections**

Connect once and Khipu fetches your positions, already priced by Trading 212, with your full order and dividend history. Khipu only reads; it never places orders.

## Steps

1. Open the **Trading 212 app**.
2. Go to **Settings → API (Beta)**.
3. Tap **Generate API key**.
4. Enable these permissions:
   - **portfolio**, for your positions
   - **history**, for your orders and dividends
   - **account**, for your **cash balance**. This one is easy to skip, and without it Khipu can't show how much cash is uninvested.
5. Copy the key. If Trading 212 gives you a key *and* a secret, copy both.
6. In Khipu, open **Settings → Connections**, find **Trading 212**, click **Connect**, and paste the **API key**, plus the **API secret** if you got one.

## Things that trip people up

- **"Cash balance not readable — the API key lacks the 'account' scope."** You created the key without the **account** permission. Positions still import; only the cash is missing. To fix it, generate a new key with **account** ticked and paste it in.
- **Only Invest and Stocks ISA accounts.** CFD accounts aren't available through Trading 212's API.
- **The first sync is slow.** Trading 212 limits how fast dividend history can be read, so a full history takes a few minutes. Later syncs are quick.
