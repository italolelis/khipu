# 10. The API takes bearer tokens only, and a token is always its owner

Date: 2026-10-05

Status: Accepted. Refined by ADR-0018: the configured sign-in provider, Auth0 or
OIDC, is the root of trust. Refined by ADR-0045: a native app's App Session is a third
bearer, and may call the Session-only Operations that ADR lists.

## Context

ADR-0009 puts a public API in front of the service layer. It needs to know who is
calling and what that caller may do. Today Khipu has neither question to answer: a
cookie session resolves to one user, and that user can do everything. There are
no roles and no permissions anywhere in the code.

The API inherits three constraints from existing documents:

- **ROADMAP § 3.2: Auth0 cannot be the authorization server for a spec-conformant
  MCP client.** The MCP authorization spec requires the RFC 8707 `resource`
  parameter. Auth0 ignores it and requires its own `audience`, so the client
  never receives a token scoped to the API.
- **The default deployment has no Auth0 at all.** `authEnabled` is false unless all
  three `AUTH0_*` variables are set. `npm run preview` clears them deliberately.
- **`docs/concepts/multi-tenancy.md`: `userId` is our id, resolved once from the Auth0 `sub` at
  the edge of a request.** A Scope can never be built from something the caller
  asserts.

The maintainer set one constraint of their own: no token may let them, or anyone,
read another user's data. There is no admin role and no impersonation.

## Decision

**Bearer tokens only. No cookies on `/api`.** The UI does not call the API
(ADR-0009), so cookie authentication there would buy only a cross-site request
forgery problem.

**Two kinds of token, behind one function:**

```
authenticate(request) → { scope, actor }      // or 401 Problem JSON
```

1. **Personal Access Tokens, first.** You mint one in `/account` while signed in,
   so Auth0, when it is configured, is the root of trust. Shown once as
   `khipu_pat_<32 random bytes>`; the prefix lets secret scanners recognise a leak.
   Stored as a SHA-256 hash, with a name, Permissions and an expiry: 90 days by
   default, a year at most, never "never", because a token that never expires is
   the one that leaks. A PAT is the only option that works on a spec-conformant
   MCP client today, and the only one that works with auth off.
2. **Auth0 access tokens, second.** A Khipu API registered in Auth0 with audience
   `https://api.khipu.example.com` and the Permissions below as its scopes.
   Accepted only from the device authorization flow (a CLI or headless agent shows
   a code that you approve) and authorization code with PKCE (desktop clients).
   Verified against JWKS; `sub` resolves through the existing
   `userIdForAuth0Sub`. **Client credentials are refused**, because a token
   with no user would have to name one.

**A token is always the user who minted it.** No request parameter, header or
claim selects a user. `systemScopeFor(userId)` stays available to `scripts/`
and background jobs, and is not reachable from the API. The only way a read will
ever cross a user boundary is ADR-0003's Grant: read-only, through `grantedScope`,
and deferred until that function exists.

**With auth off, the API still requires a PAT.** You mint it in `/account`, which
in that mode is reachable without signing in — the same trust as the rest of the
UI, since anyone who can reach the port can already see everything. The API's
security does not change with the deployment, the audit log always has an actor,
and an agent's configuration is the same everywhere.

### Permissions

A token carries Permissions, named per Zalando rules 105 and 225 as
`khipu.<resource>.<access>`:

```
khipu.transactions.read   khipu.transactions.write
khipu.categories.*        khipu.rules.*         khipu.accounts.*
khipu.portfolio.*         khipu.property.*      khipu.equity.*
khipu.subscriptions.*     khipu.goals.*         khipu.budgets.*
khipu.imports.*           khipu.sources.*       khipu.jobs.*
khipu.ai.*                khipu.profile.*       khipu.tax.*  (#46)
khipu.read                — every .read above
```

Each resource family has a `.read` and a `.write`. Anything finer drifts out of
step with the Operations it describes.

A Permission narrows what a Scope may do. It never widens it. **In code and docs
the word is Permission, not "scope"**, because `Scope` is the tenancy boundary, and
`scope.includes("khipu.rules.write")` next to `scope.userId` would be a bug waiting
to happen. "OAuth scope" appears only where it means the wire field: the `scope`
claim of an Auth0 JWT.

**The actor** is one of `SESSION` (a cookie, so every Permission the user has),
`PAT{id, permissions}`, `AUTH0_TOKEN{permissions}` or `SYSTEM` (scripts and jobs).
`defineOperation` checks it (ADR-0009). Server actions therefore keep calling
`currentScope()` — `server-action-scope.test.ts` still applies — and pass a
`SESSION` actor down.

### Operations no token can call

These are declared `sessionOnly: true` in the service wrapper, which enforces it.
They are left out of the spec, except the ones ADR-0045 lets an App Session call,
and the parity test names each one with its reason:

- **Creating, listing and revoking PATs**, so a stolen token cannot mint more.
- **Auth0 account security**: changing the email, resetting the password,
  enrolling or removing two-factor. A stolen token must not be able to lock its
  owner out.
- **Storing credentials**: a bank Connection, the OpenRouter key. Credentials
  handed to an agent pass through a model's context. Giving a bank Consent is here
  too (#192): only the reader can approve at their bank.

Nothing else is withheld. Destructive operations that can be undone, such as
deleting an account or re-applying rules to all history, are callable with the
matching `.write` Permission and accept `dry_run`.

### Audit

Every write appends an `api_audit` row: actor, `actorId`, Operation, target and
time. The audit row is the record of which token created or changed a Rule or a
categorisation (actor + `actorId` + target); it is not a column on the Rule or the
Transaction. That was chosen because it answers "which token did this" without a
migration of the tables the figures rest on, and it keeps one place to look. The
row is kept indefinitely. Revoking a PAT then comes with a list of everything it
did, and "which token did this" has an answer when an agent run goes wrong. The
audit lives in the service wrapper, so a server action is audited as `SESSION` and
a script as `SYSTEM` without either remembering to do it.

A write whose `changed` predicate reports no change writes no audit row: an empty
edit (a patch that names the values a record already holds) is not a write, and a
row for it would put noise in the list a revoked token is read against.

## Consequences

- PATs, their hashes and the audit log are new tables, in both schemas and both
  migration chains. They go through `AGENTS.md` § Schema changes like any other.
- A leaked PAT is bounded by its Permissions, its expiry and the session-only list,
  and the audit says what it touched. It is still a credential for one person's
  whole financial life within those bounds. `/account` should show the last time
  each token was used.
- Auth0 tokens add a JWKS fetch and cache. Until phase 2 of the auth work, the
  `authenticate` function has one branch.
- This does not solve MCP's authorization flow. An MCP client uses a PAT, and the
  ROADMAP finding stays open until Auth0 supports RFC 8707 or a shim is worth its
  attack surface.
