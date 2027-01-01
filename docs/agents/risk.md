# Risk map: when a change needs a human

Read by the `pr-risk` agent skill, always from `main`, to decide whether a pull
request needs a person before merge. A PR that changes this file always does.

## Owner

`italolelis`

## Always human

Any changed path matching these needs a person:

- `migrations/**`, `drizzle/**`, `drizzle.config*.ts`, `src/db/**`: schema and
  persistence. A schema change shipped wrong cannot be rolled back by an image
  revert (AGENTS.md § Schema changes).
- `src/lib/scope.ts`, `scripts/_scope.ts` and the isolation gates
  (`src/lib/__tests__/isolation.test.ts`, `scope-audit.test.ts`,
  `server-action-scope.test.ts`): every query is scoped through `Scope`.
- `src/lib/crypto.ts`, `src/lib/auth/**`, `src/lib/auth0.ts`, `src/api/authenticate.ts`,
  `src/api/auth0-token.ts`: credentials at rest and sign-in.
- `src/services/__tests__/no-model.test.ts`: the guard that keeps Khipu from calling
  a model (ADR-0043).
- `src/lib/sources/**`, `src/lib/imports.ts`: import idempotency and the
  anti-double-count keys.
- `Dockerfile*`, `deploy/**`, `renovate.json5`, `package.json` dependency majors.

Size limit: more than 15 files or 600 changed lines (docs/agents/reviewing.md: over
roughly fifteen files, take the split).

## Expensive mistakes

What to look for in a diff that no path rule catches. AGENTS.md § Non-negotiables is
the full list; these are the ones a diff shows:

- **A figure the reader sees changes** with no test proving the new value: totals,
  returns, allocation, FX, cost basis versus market value.
- **Double counting:** an import that is not idempotent on `(account_id, external_id)`,
  holdings appended instead of replaced, `periods.coversSources` ignored.
- **A model doing arithmetic or choosing a Category or Bucket** directly.
- **A query outside `Scope`**, or a table without `userId`.
- **Real figures, account names or personal details** in code, tests, fixtures or docs.
