# bunq

**Route:** connect · **Where:** the bunq app, then Khipu's **Settings → Connections**

Connect once and Khipu fetches every bunq account and sub-account on its own. Khipu only reads; it never creates payments.

> Your **crypto** at bunq isn't part of this connection. It has its own export: see [bunq crypto](bunq-crypto.md).

## Steps

1. Open the **bunq app**.
2. Go to **Profile → Security & Settings → Developers → API keys**.
3. Create a new API key.
4. **Turn on "Allow All IP Addresses"** for the key. See the box below for why this matters.
5. Copy the key.
6. In Khipu, open **Settings → Connections**, find **bunq**, click **Connect** and paste the key into **API key**.
7. Optional: under **Other IBANs you own**, list your accounts at *other* banks, separated by commas. Payments to those accounts then count as transfers between your own accounts, not as spending.

> **"Allow All IP Addresses" is the setting people miss.**
>
> Without it, a bunq key works only from the internet address it was first used from. If Khipu runs at home, that address can change without you noticing, after a router restart or when your provider reassigns it. When it does, every sync fails with:
>
> *"User credentials are incorrect. Incorrect API key or IP address."*
>
> **bunq won't let you change an existing key to "Allow All IP Addresses" later.** If you see that error, don't try to fix the old key. Create a new one with the setting on, and paste it into Khipu instead.

## What Khipu does with it

Every account, savings account and sub-account comes in with its balance. Money moved between your own bunq accounts is recognised as a transfer, not spending.
