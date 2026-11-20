# Multi-tenancy migration

The plan of record. Written before any code, because a half-scoped database is
worse than an unscoped one — it looks correct.

## Decisions

| | |
|---|---|
| **Tenant unit** | One person, one tenant. `userId` is a surrogate we issue. |
| **Auth** | Auth0 (`@auth0/nextjs-auth0` 4.25.0), or a generic OIDC provider instead (ADR-0018). The `sub` is stored once, on `users.auth0Sub` — under OIDC as `oidc:<issuer>#<sub>`, in the same column — and used only to resolve the surrogate id. |
| **Credential encryption** | Envelope: a server master key (KEK) wraps a per-user data key (DEK), stored wrapped. Credentials are encrypted with the DEK. |
| **Posture** | Design as if hosted, operate self-hosted. Isolation is covered by tests; quotas, billing and an admin surface are deferred. |
| **Ordering** | This lands before any feature work. Auth, then onboarding, then features. |

**What envelope encryption does and does not buy.** It does not stop the server
reading credentials — master key plus database is still everything. It buys key
rotation without re-encrypting data, crypto-shredding a user by destroying one
DEK, and the option to move the KEK into a KMS later without touching stored
ciphertext. Those are operational wins, not a change of threat model, and the
docs should not claim otherwise.

## The seam

Every function that touches user data takes an explicit `Scope`.

```ts
type Scope = { userId: string; db: Database };
```

`userId` is **our** id, never the provider's `sub` (Auth0's, or an OIDC issuer's). Auth0 guarantees `sub` is unique
within a tenant and does not guarantee it is stable — account linking, changing
login provider, and tenant migration all change it. It is stored once on
`users.auth0Sub` and resolved to the surrogate at the edge of a request.

**Explicit, not ambient.** An AsyncLocalStorage context would mean less churn
and would fail *silently* when someone forgets it — returning another user's
rows rather than erroring. An explicit parameter makes an unscoped call a
compile error. For a security boundary that is the correct trade: the type
checker becomes the reviewer.

Global market data — `prices`, `splits`, `fx_rates` — takes no scope, because it
genuinely is shared.

## Phases

Phase 1 is mine and must land whole. Phases 2a–2e fan out to agents in
worktrees against the committed seam. Phase 3 is the gate.

**Identifiers.** `crypto.randomUUID()` — v4, built into Node, no dependency.
Not v7: its time-ordering buys B-tree locality at millions of rows, which a
users table will never have. Not autoincrementing integers, which leak how many
users exist and allow enumeration.

**Natural keys stay natural, uniqueness comes from an index.** An early draft
composed ids as `${userId}-${sourceId}-${externalId}` so that the importer's
`DELETE ... WHERE account_id LIKE 'src-%'` would be user-scoped for free. That
was wrong twice: it makes a security property depend on prefix matching — the
exact pattern the audit flagged — and buries a 36-character UUID inside every
account id, carried as a foreign key on every transaction. Surrogate id,
natural key in its own column, composite unique index, explicit scoping on the
delete.

**1. Foundation (single commit, no parallelism)**
- `users` table; `userId` on every user-data table
- Composite unique indexes replacing the ones that would collide:
  `connections(userId, sourceId)`, `advice(userId, scope)`,
  `budgets(userId, category)`, `appSettings(userId, key)`,
  `categories(userId, id)`, `periods(userId, id)`, `meta` keyed by `userId`
- The `Scope` type and how a server component and a server action obtain one
- Envelope crypto: `key(userId)` in place of `key()`
- Fixture generator, so agents get a realistic database with no real data
- Migration assigning every existing row to the first user

**2. Scoping, in parallel, one module per agent**

| | Module | Notable |
|---|---|---|
| 2a | `db/queries.ts`, `db/rollup.ts` | The `SUM … GROUP BY` pair. Highest consequence in the codebase. |
| 2b | `lib/performance.ts`, `lib/dividends.ts` | Aggregates feeding returns; the reconciliation key. |
| 2c | `lib/signals.ts`, `lib/ai/*` | Unscoped transactions currently reach OpenRouter. |
| 2d | `lib/prices/sync.ts`, `lib/sources/*` | The destructive `DELETE … LIKE 'source-%'`. |
| 2e | `app/**/actions.ts` | Ownership checks on client-supplied ids. |

**3. The gate**
- Isolation tests: two fixture users, and no read or write may cross.
- One test per finding in the inventory that would fail silently.
- Scripts take a `--user`; `seed` no longer wipes tables unconditionally.

## What breaks silently if this is done carelessly

From the inventory. Each of these returns a plausible wrong answer rather than
an error, which is why each gets a test rather than a code review.

1. `rollup.ts` — `SUM(-t.amount) GROUP BY month, institution, category`. Feeds
   the cashflow chart, `netIncome`, `savingsRate`, `emergencyRunway` and the AI
   prompt. Unscoped it is simply a larger, believable number.
2. `importer.ts:230` — `DELETE FROM holdings WHERE account_id LIKE 'src-%'`.
   One user's import destroys another's positions.
3. `connections.sourceId` unique — the second user to connect a bank
   **overwrites the first's encrypted API key**, and then reads it.
4. `advice.scope` unique — one advice row exists in the whole database. Users
   read each other's financial advice.
5. Six server actions accept a row id from the client with no ownership check.
   A `userId` column does not fix these; each needs a second predicate.
6. `signals.ts` net-worth trend gate — `GROUP BY date HAVING COUNT(*) > 1`
   is satisfied by two *different* users each snapshotting one account.
7. `categories.id = slug(name)` — both users create "Groceries", the upsert
   changes the other's bucket, reclassifying their entire cashflow.
8. `importer.ts` idempotency `seen` set — a cross-user key collision reports
   rows as already present, so an import silently does nothing.
9. `prices/sync.ts` reads `symbolHint` from any user's holding, which encodes
   an exchange — a correct-looking price in the wrong currency.
10. `crypto.ts` returns `null` on decrypt failure, so a scoping bug presents as
    "not connected" rather than as an error.
