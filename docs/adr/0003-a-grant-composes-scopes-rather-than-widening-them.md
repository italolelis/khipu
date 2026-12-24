# 3. A Grant composes scopes rather than widening them

Date: 2026-08-30

Status: Accepted

## Context

`docs/concepts/multi-tenancy.md` states the invariant the database is built on: no read may
cross a user boundary. `src/lib/__tests__/isolation.test.ts` enforces it across
every table, and `Scope` — `{ userId, db }` — is the seam that carries it into
all 211 functions that touch user data.

A Household inverts that invariant on purpose. `docs/roadmap.md` § 2.10 had already
argued the principle and stopped short of the shape:

> A **grant**, never a flag. `is_family = true` on a user is the version that
> quietly widens every query in the app; an explicit row saying "A grants B the
> net-worth summary" widens exactly one. The isolation test must keep passing for
> everything not granted, which means the grant has to be a parameter of the
> read, not an exception inside it.

"A parameter of the read" admits three shapes, and they are not equally safe.

1. **`Scope` gains a field** — `{ userId, db, granted: UserId[] }`. Every
   existing query keeps working, because they filter on `scope.userId` alone. The
   danger is what it makes *possible*: once a scope can carry grants, the next
   person to write `WHERE user_id IN (scope.userId, ...scope.granted)` in an
   ordinary selector has widened an ordinary read, and nothing in the type
   objects. That is precisely the "exception inside the read" the roadmap names.
2. **Granted reads take an extra argument** — `householdSpend(scope, grants)`.
   Structurally safer than (1), and it means writing a second implementation of
   every reading the Household wants, each of which must re-derive what the
   per-Member version already derives.
3. **Compose a scope per grantor.** `scopeFor(userId)` already exists and is
   documented as "the only way to make one". The Household reading obtains one
   scope per granting Member and calls the selectors that already exist, then
   combines the results.

## Decision

**Option 3.** A Grant authorises constructing a read-only scope for another
Member; the Household reading composes existing per-Member readings.

`Scope` does not change. No existing query changes. No existing isolation
assertion changes — and that last point is the test of the design rather than a
convenience: if any assertion in `isolation.test.ts` has to be edited, the design
went wrong, because the old invariant is supposed to survive verbatim and the
Grant is supposed to be a new door rather than a wider one.

**One exception, added by [ADR-0043](0043-a-precomputed-result-may-be-shown-while-its-inputs-are-unchanged.md):
`Scope` carries an optional `grantedTo`, the Member it was handed to.** A
Precomputed result covers only the reader's own data, and a scope built through a
Grant is otherwise indistinguishable from the Member's own. The field widens
nothing: `userId` is still the Member being read, no query looks at `grantedTo`,
and no isolation assertion changed. `grantedScope` must set it. A granted scope
without it would be served, and would save, the granting Member's stored results.

The authorisation lives in one function:

```
grantedScope(viewer, grantor) -> Scope     // throws unless a Grant row exists
```

`scopeFor` remains callable with any id, exactly as callable as it is today, so
this neither strengthens nor weakens what already exists. What closes the gap is
a source guard asserting that Household code obtains scopes only through
`grantedScope` — the technique `design-system.test.ts` already uses for raw date
inputs and hand-rolled category pickers, chosen because the failure it catches is
invisible to the type checker.

Four properties of a Grant follow from the same reasoning and are settled here:

- **Read-only by definition**, not by configuration. No Grant permits an edit.
- **Per Account**, so what is household is a choice rather than an inference.
- **One way**, so A reading B does not entitle B to read A. Two Members can
  therefore see different Households, which is correct.
- **Visible to both, revocable by either**, one Account at a time. A grant the
  subject cannot see is surveillance.

## Consequences

**Revocation is nearly free, and has exactly one hard edge.** `lib/cache.ts`
memoises within a request and deliberately not across them, so no derived
analysis outlives the read that produced it — a revoked Grant stops mattering on
the next request without anything being invalidated. The exception is the
`advice` table, which persists generated prose per user: once a sentence quotes
another Member's figure, revocation would mean scrubbing text. So **Household
data never enters the AI snapshot.** Advice cannot reason about the household,
which is the price of revocation being total.

**The first slice is spend by Bucket, and the reason is vocabulary.**
`SPEND_BUCKETS` is a global constant; Categories are per-user rows. So a
household reading at Bucket granularity needs no mapping between two Members'
category trees, and one at Category granularity needs that mapping built first —
"Groceries & household" and "Food" are different rows in different scopes with
different buckets. Category-level sharing is a later slice with a real dependency,
not a refinement of this one.

**Two figures cannot simply be added.** A Joint Account imported by both Members
is the ordinary case, so the reading deduplicates on account identity and states
which copy it used; a Member whose reporting currency has no rate is excluded and
named, exactly as `sumInBase` already does; and a month any Member's data does
not cover is marked `partial` through the existing `COVERAGE` machinery rather
than totalled as if it were complete.

**It works only where Auth0 does.** Self-hosted mode permits exactly one user by
design — `currentScope()` throws `AmbiguousUserError` rather than guessing — so a
Household requires the hosted posture. This is the first feature where
`docs/concepts/multi-tenancy.md`'s "design as if hosted, operate self-hosted" has a cost rather
than being free.

**Deferred, with reasons rather than silence.** Income is out of the first slice,
because a household savings rate compounds Khipu's stated-versus-observed income
caveat across two people. Zusammenveranlagung is a side effect and not a goal, so
nothing should be built toward tax-shaped figures by accident. And the Amex export
that carries two cardholders on one account is an attribution problem inside one
Member's import, not a Household one, despite sharing the word "shared".
