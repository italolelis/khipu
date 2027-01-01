# Try the demo household

Khipu can fill an empty database with an invented household, so you can click
through every page before connecting a single real account. It needs a
[checkout](install.md#from-source) (Node 26 and npm), not the Docker image.

```bash
git clone https://github.com/italolelis/khipu.git
cd khipu
npm install
npm run seed:demo        # creates data/khipu.db with the demo household
npm run dev              # http://localhost:3000
```

The household is invented: eighteen months of an invented household's accounts in Berlin, a
credit card, a broker, some crypto, two properties, employee equity, pensions and
goals. It exercises the whole app, including the parts that depend on country, such
as German tax and property costs, and the parts that exist to say "I do not know".

## Keep it beside real data

`seed:demo` **only loads into an empty database**, so it can never mix with real
data. If you already have a real database, point the demo at its own file:

```bash
KHIPU_DB=data/demo.db npm run seed:demo
KHIPU_DB=data/demo.db npm run dev
```

## Options

```bash
npm run seed:demo -- --offline            # skip the price lookup at the end
npm run seed:demo -- --write-files exports # also write the bank and broker exports it imports
```

At the end, the demo prices its securities. Only their identifiers leave the
machine, to the price provider; `--offline` skips that, and positions then read at
cost until you run `npm run prices`.

`--write-files <dir>` writes the same statements the demo imports as files, so you
can try **Accounts → Import** by hand with realistic input, and see what a skipped row
or a second upload of the same file looks like.

## What to look at

- **Overview**: one figure, then what is worth acting on. Open a signal to see the
  figures it rests on.
- **Cashflow** and **Transactions**: where the money went, by category, and rules
  that did the sorting.
- **Portfolio**: market value against cost basis, and returns. Anything not priced
  yet is said, not hidden.
- **Net worth** and **Accounts**: some balances are reported by the bank and some are
  derived from transactions, and each says which.

When you are ready for your own data, start with an empty database and
[import your first account](first-import.md).
