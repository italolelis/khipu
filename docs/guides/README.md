# Getting your money into Khipu

Khipu reads your accounts in one of two ways, depending on what each provider allows.

| | How | What you do |
|---|---|---|
| **Connect** | Khipu fetches your data on its own, on a schedule | Create a key once, paste it into **Accounts → Connections** |
| **Export a file** | You download a statement and upload it | Repeat whenever you want the figures up to date |

Wherever a provider offers a connection, use it. You set it up once and Khipu stays current without you. Files are for providers that don't offer one, and for most banks that's the only option.

## Your providers

| Provider | Route | Guide |
|---|---|---|
| bunq | Connect | [bunq](import/bunq.md) |
| Trading 212 | Connect | [Trading 212](import/trading-212.md) |
| Kraken | Connect | [Kraken](import/kraken.md) |
| Wise | File | [Wise](import/wise.md) |
| ING (Germany) | File | [ING](import/ing.md) |
| N26 | File | [N26](import/n26.md) |
| American Express | File | [American Express](import/american-express.md) |
| Trade Republic | File | [Trade Republic](import/trade-republic.md) |
| Nubank | File | [Nubank](import/nubank.md) |
| bunq crypto | File | [bunq crypto](import/bunq-crypto.md) |

## Five rules that apply to every file

1. **Upload the file exactly as you downloaded it.** Don't open it in Excel or Numbers and save it again. Saving rewrites the character encoding and the separators, and the file stops being readable. If you want to look inside, open a copy.
2. **Don't rename it.** Some providers put the account number in the filename (Wise and Nubank do), and that's how Khipu knows which account the file belongs to.
3. **Overlapping is fine.** Upload January–June, then March–September, and you won't get anything twice. Khipu recognises transactions it already has. When in doubt, choose a longer period.
4. **Choose the longest period the provider allows.** The longer the history, the more Khipu can say about trends, budgets and what you paid for your investments.
5. **Drop files on Accounts → Import.** Khipu works out which provider each file came from, so you don't have to tell it. You can drop several at once.

## Something didn't come through?

**Accounts → Import** lists every upload, with anything Khipu skipped and why. A skipped row comes with a reason ("couldn't read the amount", "this kind of entry isn't supported yet"). It's never dropped silently.
