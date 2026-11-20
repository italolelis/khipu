<!--
The title is a Conventional Commit, at most 72 characters: `feat(scope): ...`,
`fix(scope): ...`. CI checks it, because a squash merge puts it on main.
-->

## What

<!-- What this changes, in a sentence or two. -->

## Why

<!--
The reasoning, not the diff: what was wrong, why it was hard to see, and what
invariant this protects. If it changes a figure, say which and how you checked it
against a source outside the app.
-->

## Release-note label

<!-- One of: enhancement, bug, performance, documentation, dependencies, security. A corrected figure is a bug. -->

## Checklist

- [ ] `npm run test:unit`, `npm run lint` and `npm run build` pass
- [ ] `npm run test:pg` passes, if this touches `src/storage/`, SQL or a migration
- [ ] The title is a Conventional Commit
- [ ] Nothing from `data/` is staged (no `.db`, `.keyfile` or `.env.local`)
- [ ] No real figures, account names, IBANs or personal details in code, tests, fixtures, docs or screenshots
- [ ] A figure that cannot be defended is withheld with a reason, not shown as zero
- [ ] The reasoning is in the code or the docs, not only in this description
