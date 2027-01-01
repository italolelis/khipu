# Khipu MCP server

Lets an MCP client (Claude Desktop, Claude Code) read your Khipu figures. It is a thin
client of Khipu's public API: it holds no data, imports no application code, and every
tool call is an API call made with your Personal Access Token, so the API's Permissions
and audit trail apply. Why it is built that way: `docs/adr/0012-the-mcp-server-is-a-thin-client-of-the-public-api.md`.

## Tools

| Tool | What it does | Permission |
|---|---|---|
| `get_net_worth` | Net worth, assets, liabilities and the rest of the Net worth page. Every figure is `KNOWN` with its provenance or `WITHHELD` with a reason. | `khipu.accounts.read` |
| `get_cashflow` | One month (`month`, `YYYY-MM`) or the recent N months: income, spending by bucket and category, savings rate (withheld when no income landed). | `khipu.transactions.read` |
| `get_signals` | What the overview ranks as worth acting on, each with the figures it rests on. | `khipu.read` |
| `get_cash_position` | Emergency-fund runway (withheld until a month has closed) and idle cash. | `khipu.read` |
| `search_transactions` | One page of filtered transactions (dates, account, category, bucket, text) with `next_cursor`; `count` and `totals` are of the whole filtered set. | `khipu.transactions.read` |
| `list_accounts` | Accounts with balance and base balance, each `KNOWN` (reported or derived) or `WITHHELD` with a reason. | `khipu.accounts.read` |
| `get_budgets` | Budgets and whether the plan fits income (withheld when income is unknown). | `khipu.budgets.read` |
| `list_subscriptions` | Recurring commitments, most expensive first; an unpriced one has its cost withheld. | `khipu.subscriptions.read` |
| `create_subscription` | Track a recurring commitment: name, price per charge, currency, billing cycle, billing anchor (`anchor_on`), optional Category and note. Answers with its `id`. Preview, then confirm. | `khipu.subscriptions.write` |
| `update_subscription` | Change those terms by `subscription_id`; what is left out stays as stored, and `null` clears the Category or the note. | `khipu.subscriptions.write` |
| `end_subscription` | Mark it ended on `ended_on`. Its charges and price history stay, and it stays listed as ENDED. | `khipu.subscriptions.write` |
| `categorise_transaction` | Set or clear one Transaction's Category (a hand decision no rule overwrites). Preview, then confirm. | `khipu.transactions.write` |
| `create_rule` | Add a categorisation rule and re-file history by it. The preview says how many rows it would move. | `khipu.rules.write` |
| `get_portfolio` | Holdings and allocation. Cost basis and market value are separate figures; market value is `WITHHELD` for an unpriced position, and the total waits for every position. | `khipu.portfolio.read` |
| `get_performance` | TWR, MWR (its withheld reason passed through unchanged), drawdown, volatility. | `khipu.portfolio.read` |
| `get_dividends` | Received, trailing and projected (derived) dividends, payers and calendar. | `khipu.portfolio.read` |
| `list_categories` | The category tree with each Bucket. | `khipu.categories.read` |
| `list_rules` | Categorisation rules in application order. | `khipu.rules.read` |
| `get_rule_drift` | How many transactions the rules would re-file now. | `khipu.rules.read` |
| `list_properties` | Properties with their loans; figures known or withheld. | `khipu.property.read` |
| `get_property` | One property's costs, instalments and valuations, with the ids the writes take. | `khipu.property.read` |
| `get_equity_summary` | Employer equity: scenario, realised and owed, kept apart. Optional `employer_id`. | `khipu.equity.read` |
| `get_job` | A background job's state, phase, message and result link, by id. | `khipu.jobs.read` |
| `get_wrapped` | One wrapped year (`year`), frozen as it was computed the day it was wrapped; withheld figures carry their reason. A year before the Wrapped cutoff, or not wrapped yet, is an error saying which. | `khipu.wrapped.read` |
| `wrap_year` | Wrap a year: a last sync and price refresh where the token may, then the facts, frozen for good. Returns the job. Asks the owner first, because a year is wrapped once. | `khipu.wrapped.write` |
| `update_transaction` | Mark one Transaction as an internal transfer, or not. Preview, then confirm. | `khipu.transactions.write` |
| `split_transaction` | Divide a Transaction across Categories (empty removes the split). | `khipu.transactions.write` |
| `create_category` / `update_category` | Add a Category; rename, re-parent or change the Bucket (the preview says which past months re-bucket). | `khipu.categories.write` |
| `merge_categories` | Merge Categories into another, or delete them; the preview reports the whole impact. | `khipu.categories.write` |
| `update_rule` / `delete_rule` / `reapply_rules` | Change or delete a rule, or re-run all rules; each previews how much history it re-files. | `khipu.rules.write` |
| `set_budget` / `clear_budget` | Set or remove a Category's monthly budget. | `khipu.budgets.write` |
| `create_property` / `update_property` / `delete_property` | Record, change or delete a property. A sold one is updated, not deleted. | `khipu.property.write` |
| `add_property_cost` / `update_property_cost` | Record or change one cost of a property, paid or not. | `khipu.property.write` |
| `add_instalments` / `update_instalment` / `set_instalment_payment` | What is owed to the seller: one or a run, changed, marked paid or unpaid. | `khipu.property.write` |
| `add_valuation` / `choose_valuation` | Record an estimate; choose the one the property is carried at. | `khipu.property.write` |
| `create_loan` / `update_loan` / `close_loan` / `add_loan_event` | A loan's terms, its end, its payouts and overpayments. | `khipu.property.write` |
| `delete_property_item` | Delete one cost, instalment, valuation, loan or loan event (`kind`, `id`). | `khipu.property.write` |
| `add_transaction` / `delete_transaction` | Enter a Transaction by hand, or delete one entered by hand. A bank's own is refused. | `khipu.transactions.write` |
| `delete_subscription` | Delete a tracked subscription; its charges stay. | `khipu.subscriptions.write` |
| `start_sync` | Start syncing one Source (`source_id`) or all (`all`); returns the job ids. A Source already syncing is an error naming its job. | `khipu.sources.write` |
| `refresh_prices` | Start a market price refresh; returns the job. | `khipu.portfolio.write` |
| `wait_for_job` | Wait at most `max_seconds` (default 20, cap 60) for a job; says FINISHED with the result link, or STILL_RUNNING. | `khipu.jobs.read` |

Facts that are not recorded are omitted from a result, never `null`.

**The subscription writes change Khipu's record and nothing else.** No payment method is
charged, no provider is contacted, and `end_subscription` does not cancel the service: it
records that the owner did. Validation and renewal dates are the API's, the same as in the
app, and a refused argument is named in the error (`body.currency: must match …`).

| `whoami` | The token in use: name, kind, Permissions and expiry. Never the secret. | none |

**Some of the API's reads have no tool.** `GET /overview`, `GET /money-flow`,
`GET /commitment-forecast`, `GET /performance-points`, `GET /realised-gains`,
`GET /refused-trades`, `GET /transactions/{id}`, `GET /statement-institutions`,
`GET /sources` and a range of `GET /cashflow-months` were added for a native app and are API-only.

Every tool is read-only unless it says otherwise, and sets all four MCP annotations.

**The list a client sees depends on the token.** The server asks the API who the token is
(`GET /token`, kept for a minute) and lists only the tools whose Permissions it holds, in a
fixed order; `khipu.read` covers every read. A token that cannot be described (no token, a
wrong one, Khipu down) gets every tool, and each call explains what to fix. The API still
checks every call, so the filter is a courtesy and never the gate.

## Set up

1. In Khipu, create a Personal Access Token (Account, Tokens) with the Permissions the
   tools you want need. Grant as little as will do.
2. Run the server from this repository. `npm run mcp` compiles the package and serves
   the protocol on stdio, reading two environment variables:

   | Variable | Example |
   |---|---|
   | `KHIPU_URL` | `http://localhost:3000` (no trailing `/api`) |
   | `KHIPU_TOKEN` | `khipu_pat_EXAMPLE-not-a-real-token` |

A missing or wrong variable does not stop the server: it starts, and each tool call
answers with an error naming what to fix.

### Claude Desktop

`claude_desktop_config.json` (Settings, Developer, Edit Config):

```json
{
  "mcpServers": {
    "khipu": {
      "command": "npm",
      "args": ["run", "--silent", "mcp"],
      "cwd": "/path/to/khipu",
      "env": {
        "KHIPU_URL": "http://localhost:3000",
        "KHIPU_TOKEN": "khipu_pat_EXAMPLE-not-a-real-token"
      }
    }
  }
}
```

If your Claude Desktop does not honour `cwd`, build once (`npm run mcp:build`) and point at
the file instead: `"command": "node", "args": ["/path/to/khipu/packages/mcp/dist/main.js"]`.

### Claude Code

```sh
claude mcp add --env KHIPU_TOKEN=khipu_pat_EXAMPLE-not-a-real-token \
  --env KHIPU_URL=http://localhost:3000 \
  --transport stdio khipu -- npm run --silent --prefix /path/to/khipu mcp
```

`--silent` matters: stdout is the protocol, and npm's banner would corrupt it.

## Remote (Streamable HTTP)

The same tools over HTTP, for a client that is not on the machine running the server. One
endpoint, `POST /mcp`, stateless (no session, no stream: `GET` and `DELETE` answer 405).

```sh
KHIPU_URL=http://localhost:3000 npm run mcp -- --http     # or KHIPU_MCP_TRANSPORT=http
claude mcp add --transport http khipu http://127.0.0.1:3333/mcp \
  --header "Authorization: Bearer khipu_pat_EXAMPLE-not-a-real-token"
```

| Variable | Default | |
|---|---|---|
| `KHIPU_URL` | none | Khipu, without `/api`. |
| `KHIPU_MCP_HOST` / `KHIPU_MCP_PORT` | `127.0.0.1` / `3333` | Where it listens. Local by default. |
| `KHIPU_MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | Comma-separated `Host` values (a name, or `name:port`). |
| `KHIPU_MCP_ALLOWED_ORIGINS` | any localhost origin | Comma-separated exact origins (`https://app.example`). |

`KHIPU_TOKEN` is ignored here: **the token is the caller's**. Every request must carry
`Authorization: Bearer <token>`; without one the answer is 401 with `WWW-Authenticate:
Bearer` and nothing runs. The token is forwarded to Khipu for that request alone, so the
tool list, the data and a write's confirmation handle are the token's own. It is never read
from the query string and never logged. The token is verified with Khipu (`GET /token`)
before the body is read: a token Khipu rejects is 401 with `WWW-Authenticate: Bearer`, and
a Khipu that cannot be reached is 503. (On stdio, a bad token still lists the tools and each
call returns an error, since there is no request to refuse.)

Checked before the token, because the SDK checks none of it: a `Host` outside the allowlist
or an `Origin` outside it is 403 (DNS rebinding, and a browser tab posting to localhost). A
request with no `Origin` is a non-browser client and is allowed. Bodies over 1 MiB are 413.
Behind a real hostname, set both allowlists to it and put TLS in front: this server speaks
plain HTTP. `import_statement` is never offered over HTTP, because it reads files from the
server's own machine.

A container build is `packages/mcp/Dockerfile` (`docker build -t khipu-mcp packages/mcp`),
which runs `node dist/main.js --http`. It is separate from the app image, which is unchanged.

`GET /live` answers 200 `{"status":"live"}` before the Host, Origin and token checks, so a
probe with the pod IP as Host and no token passes. It says the process is up and never calls Khipu.

### Deploying (Kubernetes)

- **Image:** `ghcr.io/italolelis/khipu-mcp`, published by CI for amd64 and arm64 with the
  same tags as `khipu` and `khipu-migrations` (one release, one commit, three images).
- **Command:** `--http` is the default `CMD`; it listens on `0.0.0.0:3333`.
- `KHIPU_URL`: the app's in-cluster Service URL, for example `http://khipu.khipu.svc.cluster.local:3000`.
- `KHIPU_MCP_ALLOWED_HOSTS`: the public hostname, for example `mcp.khipu.example` (no port needed).
  Add `KHIPU_MCP_ALLOWED_ORIGINS` only for a browser client.
- **TLS** ends at the ingress; the pod speaks plain HTTP.
- **Liveness:** `httpGet` on `/live`, port 3333.
- **No token in the pod:** it holds no secret. Each client sends its own
  `Authorization: Bearer` Personal Access Token, which is forwarded to Khipu per request.

Claude Desktop's remote servers with custom headers are a limited beta, so for Claude
Desktop stdio (above) remains the dependable path.

### A hostname that resolves to a private address

**Claude Code's built-in HTTP client would not connect to a public hostname that resolves to
a private address**, as split DNS does (`*.home.example` → `192.168.x.x`). Found
on Claude Code 2.1.285: `claude mcp add --transport http …` reported `ENOTFOUND: getaddrinfo
ENOTFOUND <host>` for every such name, while macOS, Node, Bun and `dig` all resolved it and
`example.com` resolved fine through the same client. It looks like a guard against DNS
rebinding; the server is not involved, and `curl` against the endpoint answers normally.

Bridge it with [`mcp-proxy`](https://github.com/sparfenyuk/mcp-proxy): Claude runs it over
stdio and the proxy makes the HTTP connection, sending `API_ACCESS_TOKEN` as
`Authorization: Bearer`:

```sh
claude mcp add khipu -s user --env API_ACCESS_TOKEN=khipu_pat_EXAMPLE-not-a-real-token -- \
  mcp-proxy --transport=streamablehttp --stateless https://mcp.khipu.example/mcp
```

Two cautions that cost a token the first time:

- **Run that in your own terminal**, not through an agent's shell: the command line, token
  included, lands in the agent's transcript.
- **Check health with `claude mcp list`, never `claude mcp get`**: `get` prints the
  configured headers and environment, token included.

## Developing

```sh
npm run mcp:build        # tsc -p packages/mcp, to packages/mcp/dist
npm run test:unit        # includes packages/mcp/test
npx @modelcontextprotocol/inspector npm run --silent mcp   # poke it by hand
```

The package has its own `package.json` and `tsconfig.json`, but its dependencies are also
root devDependencies at the same range (a test keeps them equal), so one `npm ci` at the
root is enough and the app's container image never contains it.

### Adding a tool

1. If the operation is not in `api/openapi.yaml` yet, add it there and run `npm run api:types`.
2. Create `src/tools/<name>.ts` with `defineTool({ name, title, description, inputSchema,
   outputSchema, annotations, permissions, run })`; `permissions` lists every Permission the
   tool needs (`[]` for none) and decides who is shown the tool. Build the outputSchema from `src/figures.ts`; call the
   API with `api.request((c) => c.GET("/path"))`; return `success(structured, oneLineSummary)`
   or the failure result.
3. Add it to `TOOLS` in `src/tools/index.ts`.
4. Test it in `test/<name>.test.ts` with `startMcp()` from `test/harness.ts`.

### Adding a WRITE tool

Use `defineWriteTool` (`src/write.ts`) instead of `defineTool`: give it `permissions` (every
Permission the write needs, such as `["khipu.rules.write"]`; the server lists the tool only to a
token that holds them, so a `khipu.read` token never sees it), `inputSchema` (without
`confirm`, which is added), `resultSchema`, `annotations: { destructiveHint, idempotentHint }`,
`send(args, api, { dryRun, idempotencyKey })` (call the API with `dry_run` and the
`Idempotency-Key` header as given, return the result projected without nulls) and
`summarise(result)`. The preview/confirm flow, the signed handle and its refusals come for free.
Copy `tools/categorise-transaction.ts`, and decide `destructiveHint` and `idempotentHint` in its
header comment.

### Testing a tool

```ts
const mcp = await startMcp({ permissions: ["khipu.accounts.read"] });
await mcp.scope.store.accounts.create(/* seed the throwaway store */);
const r = await mcp.callTool("get_net_worth");   // validated against the tool's outputSchema
```

`startMcp` connects the SDK client to the server in memory, with the API client's `fetch`
set to the catch-all route's handler over the throwaway test store and a token minted
through the token Operation. `callTool` fails the test if a successful result does not match
its outputSchema or holds a null, NaN or a withheld figure with no reason.
