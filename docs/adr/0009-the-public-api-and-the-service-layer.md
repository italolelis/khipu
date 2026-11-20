# 9. The public API is spec-first, and every caller goes through one service layer

Date: 2026-10-05

Status: Accepted. Changes the rule in `AGENTS.md` § Code: "server actions are
the only mutation path from the UI" still holds, but a server action is now a
caller of a Service, not the place a mutation is written.

## Context

The maintainer wanted an API that agents can call, and an MCP server on top of it later.
The API must cover everything the UI can do. Ideally Khipu itself uses the API too,
so the two cannot drift apart.

ROADMAP § 3.2 had already found the obstacle. All 125 server actions get their
identity through `currentScope()` → `auth0.getSession()`, which reads a cookie. A
caller presenting a bearer token gets `NotAuthenticatedError` from every one of
them. So no API can reuse the actions. Its handlers would have to sit on top of
`src/lib/*`.

That leaves the actions and the handlers putting the same steps together twice.
`commitStatement` parses the file, ingests it, refreshes advice and revalidates
three paths. A handler written next to it would repeat three of those four steps.
The first change made to an action and not to its handler would leave the agent
and the screen disagreeing about what an import does. Nothing would catch it.
The disagreement would show up only when an agent quoted a figure the screen
did not show.

Three ways of having "Khipu use the API" were weighed:

1. **The UI moves onto HTTP.** The browser calls `/api` for writes, and server
   components fetch from their own server. One wire representation for everyone,
   but every page pays a loopback hop. It also means rewriting 125 actions and
   every view, at a cost the owner does not need to pay.
2. **The API sits beside the UI and shares nothing.** Cheapest today, and it drifts
   exactly as described above.
3. **One application layer under every caller.** Pages render exactly as they do
   now.

## Decision

**Option 3, built hexagonally.** `src/domain/` already holds the ports and
`src/storage/` the adapters that implement them. The missing piece is the
application layer between the code that calls in and the code that gets called.

```
driving adapters                 application          domain        driven adapters
server actions      ─┐
/api dispatcher     ─┤
/internal/* routes  ─┼─→  src/services/*  ─→  src/lib/*  ─→  scope.store  ─→ src/storage/*
server-component    ─┤    (Operations)        (logic)        (ports)         sources, prices
  pages             ─┤
scripts/            ─┘
```

**A Service is one module per feature, `src/services/<feature>.ts`. An Operation
is one function in it.** Every Operation takes `(ctx, input)` with
`ctx = { scope, actor }`, and is declared through a single wrapper,
`defineOperation({ permission, kind, sessionOnly?, run })`. That wrapper is the one
place that:

- checks the actor's Permission, and refuses a `sessionOnly` Operation to any token
  (ADR-0010);
- opens the transaction (`transact`);
- runs `dry_run` by doing the real write and rolling it back;
- honours `Idempotency-Key`;
- writes the audit row for every write.

None of that can be forgotten by an adapter, because no adapter does it.

**Reads go through Services too.** Pages call the same read Operation the API
calls, and get domain types back in camelCase. Only the API adapter maps them to
the wire format. A page calling `analysePerformance` directly while the API calls
it through a Service would produce the drift option 3 exists to prevent.

**Next-specific concerns stay in the adapters**: `revalidatePath`, `FormData`
parsing and HTTP status codes. A Service knows nothing about the transport that
called it.

**The rule is enforced by a source guard, not by convention.** In the manner of
`domain-has-no-storage.test.ts`, a test walks the static import graph. It fails
if a driving adapter imports `@/lib` logic, `scope.store` or `@/db` instead of
going through `@/services`. Pure helpers (`format`, `utils`) are allowed. Without
the guard, the first rushed fix goes straight from an action to `scope.store`,
and "never written twice" stops being true without anyone noticing.

### The contract

**Spec-first** (Zalando rules 100–101). `api/openapi.yaml` is written by hand and
linted against the Zalando ruleset. TypeScript types are generated from it with
`openapi-typescript`. It is the contract a Go backend (ADR-0005) would implement
in a language-neutral form, and generating the spec from Zod would have made it a
by-product of TypeScript.

**The spec does the routing.** One catch-all, `src/app/api/[[...path]]/route.ts`,
routes requests and validates them against the spec, and validates responses too
in tests. It dispatches on `operationId`. **`operationId` is the Operation's own
name**, and the handler map is typed from the generated types, so a spec
operation with no handler fails to compile. Hono was rejected because its router
would be a second list of routes to keep in sync with the spec. One Next route
file per path was rejected because it copies the spec's paths into the
filesystem.

**Zalando's guidelines, with two recorded deviations:**

- snake_case property names (rule 118), all the way through, with no mapping layer
  to camelCase inside the client. A mapping layer is where `value` and
  `marketValue` get swapped without anyone noticing.
- UPPER_SNAKE_CASE enum values (240).
- Plural kebab-case paths (129, 134), with no verbs in URLs (141): an action is a
  resource, as in `POST /category-merges` or `POST /rule-applications`.
- No version in the URL (115).
- Problem JSON errors (176), cursor pagination (160), the money object (173),
  JSON Merge Patch for `PATCH`.

**Deviations.** (a) Rule 146 (limit the number of resource types) is off: the
guideline sizes an API to one bounded context, and this is one API for the whole
app, which the maintainer asked for. (b) Rule 136's check is overridden for the root path
`/` only, because the API root is the one path the shipped rule cannot express. Any
further deviation is added here with its reason, or not made.

The domain-to-wire mapping lives in the API adapter. It is typed against the
generated types, so a field that is missing or misspelled fails to compile.

**Every figure on screen is a resource.** "Arithmetic is never done by a model":
an API that returned only transactions and holdings would leave an agent asked for
a savings rate to work it out itself, and get it wrong in a way that looks right.
Net worth, cashflow months, allocation, TWR/MWR and drawdown, dividends, signals,
budget variance and runway are all read resources, computed by the function the
page uses.

**A figure is a union, never a `null`:**

```json
{ "status": "KNOWN", "value": { "amount": 41250.10, "currency": "EUR" },
  "provenance": "DERIVED", "derived_from": ["…"] }
{ "status": "WITHHELD", "reason": "needs money in and money out — these flows all run one way" }
```

This is AGENTS.md § "A figure that is not there says why", applied to the wire. An
agent that reads `null` will make up a number. An agent that reads the reason can
pass it on. Rule 123 makes `null` and absent mean the same thing, which already
rules out `null` as a way of saying "withheld". Cost basis and market value are
separate named fields, never one `value`.

**Previews are the real write, rolled back.** Every mutation accepts `dry_run=true`
and returns exactly the response the real call would, plus `"dry_run": true`. This
replaces the UI's eight separate preview actions, so a preview is no longer
written once and the commit again, and the two cannot disagree. Imports are the one
exception, because they carry a file:

1. `POST /imports` stores the upload and returns a Staged Import holding its
   preview. The upload lives in the database, scoped to its user, never on disk,
   and expires after an hour.
2. `POST /imports/{id}/commit` applies exactly what was previewed.

Today the file is uploaded twice, so the commit can parse different bytes from the
ones the preview showed. The staged import closes that gap.

**Anything slow or outside the process is a job.** Syncs, price refreshes and every
LLM call return `202 Accepted` with `Location: /jobs/{id}`. The result is stored on
the job row for 24 hours. An agent's HTTP client would time out on a 40-second
model call and retry it, and the retry bills the owner twice. The `jobs` table and
its heartbeat already exist, and the work stays in-process, so `replicas: 1`
stands.

### Where it is served

One process. The API is at `/api/*` on the app host. A later
`api.khipu.example.com` is a reverse proxy to the same process that strips the
`/api` prefix. The rendered reference is at `/api/docs` and the raw spec at
`/api/openapi.yaml`. Both are public and exempt from the proxy, like `/live`.

The nine route handlers already under `/api` are internal (job polling, the two
background triggers, logos, live prices, the AI snapshot, the DB probe, rule
drift, securities). They move to `/internal/*` with unchanged behaviour. Where one
of them answers a question an agent would ask, such as jobs, securities, rule
drift or live prices, the public operation is added as a separate entry in the
spec, calling the same Operation.

## Consequences

**A Service has to exist before a feature can be called over HTTP.** Each feature
lands as one change:

1. its part of the spec;
2. its Operations;
3. its server actions and pages reduced to calls into those Operations, which is
   mostly changing imports.

There is never a period in which a feature has two mutation paths. The order:

1. **Foundation:** spec pipeline, dispatcher, `defineOperation`, PATs, Problem
   JSON, pagination, audit, docs.
2. **Transactions, categories and rules.**
3. **Accounts, imports, sources and jobs.**
4. **Everything else.**

**There are no ETags in the first version.** An agent and the UI editing the same
row at the same moment get last-write-wins. This is recorded as a known gap, not
an oversight.

**The Go split gets cheaper.** If ADR-0005's backend happens, it implements the
spec and replaces `src/services/` underneath it. Pages then switch from calling
Operations in-process to calling the API over HTTP, in one adapter.

**Household Grants wait for `grantedScope`** (ADR-0003). Nothing here blocks them:
a granted read is an Operation whose `ctx.scope` was obtained through
`grantedScope`.

**The MCP server is a separate, thin client** of this API, authenticated with a PAT.
It uses stdio and Streamable HTTP. It goes through the same contract, auth and
audit as any other caller, so if MCP can do something, so can the API.
