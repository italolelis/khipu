# 34. The public history starts at a squashed baseline

Date: 2026-11-20

Status: Accepted. Settled in a grilling session on preparing the open-source
release.

## Context

Khipu was built for two years in a private repository, against one real
household's finances. An audit before publishing found that household in the
tracked tree: a payer's name and an IBAN in import fixtures, a card number
suffix, a script holding a real payment schedule, and real balances quoted in
the roadmap and the design notes as worked examples. Cleaning the tree removes
them from the current commit only. Every one of them is still in the history,
and some commit bodies quote figures too.

Three ways to publish were considered:

- **Make the existing repository public.** This publishes all of the above. Not
  an option.
- **Rewrite the history** with `git filter-repo` and force-push. This keeps
  roughly a thousand commits whose bodies carry the reasoning. But amounts and
  names written in prose do not match a list of strings, so the rewrite can
  fail without anyone noticing. GitHub also keeps the old objects reachable
  through pull request refs until Support purges them. The failure is silent,
  which is exactly the kind this project refuses.
- **Start a new public repository from one squashed commit**, and keep the
  private repository, renamed, as the archive.

## Decision

**The public repository starts at a single squashed commit, tagged at the
version `package.json` carried at the cut.** The private repository is renamed
`khipu-private` and kept as it was. References to its issues are rewritten as
`khipu-private#NNN`. That keeps each pointer readable for the maintainer and
stops it resolving to an unrelated issue in the new repository.

## Consequences

- Commit bodies before the cut are not public. This costs less than it seems,
  because this project's rule is that the reasoning lives in the code, the ADRs
  and `AGENTS.md`, not only in commit messages. Those all carry over.
- `git blame` in the public repository stops at the baseline for every line
  that existed then.
- Open issues were not copied automatically, because their bodies were never
  audited. Each one is recreated by hand with a scrubbed body.
- The container image keeps its name, `ghcr.io/italolelis/khipu`, so existing
  deployments do not change. Image tags built before the cut came from the
  unscrubbed tree.
