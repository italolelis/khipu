# 35. Problem types live under the project's domain, not a deployment's

Date: 2026-11-20

Status: Accepted. Settled in a grilling session on preparing the open-source
release.

## Context

The public API reports errors as RFC 9457 problem details. A problem's `type` is
a URI, and clients branch on it. ADR-0009 and ADR-0010 put that URI under the
maintainer's own API host. A type URI identifies a kind of error, so it should
not change. A personal deployment's host can change, and it means nothing to
anyone else's installation.

Three answers were considered:

- **Derive the base from each deployment's own URL.** Then the same error has a
  different `type` on every installation. A client written against one
  installation stops recognising errors from the next, which defeats the
  purpose of a type.
- **A GitHub URL to the docs page.** This resolves today. It breaks if the
  repository moves, and changing a type URI is a breaking change for every
  client.
- **A domain the project owns and intends to keep.**

## Decision

**Every problem type is `https://khipu.money/problems/<slug>`.** That URI is the
same on every installation. Until the project site exists, `/problems/`
redirects to `docs/reference/problems.md`, which has an anchor for each slug.
No installation, the maintainer's included, runs on the apex, so the type URIs
never depend on where any one installation runs.

## Consequences

- Changing the base again is a breaking API change: `!` in the commit subject,
  and a major release once Khipu is past 1.0.
- Adding a problem type means adding its anchor to `docs/reference/problems.md`.
