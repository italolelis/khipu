# Delegating work, and what a wide refactor costs

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a
> one-line pointer here. Moved because it applies only in a specific
> situation, not on every change — keeping it out of the always-loaded
> `AGENTS.md` trims context without losing a word of the reasoning.


**Written after khipu-private#174 spent an hour and a half moving two functions onto a port,
and khipu-private#144 and khipu-private#146 spent about 1.35M subagent tokens between them doing the work
those two unblocked.** The results were correct in all three cases and the
process was not. Everything here is a rule with a receipt.

### The orchestrator does not implement

**Subagents implement, on Sonnet. The orchestrator researches, decides and
reviews, on Opus.** khipu-private#144 and khipu-private#146 each spent about 670k tokens on Opus writing
mechanical adapter code and `.sql` pairs — work that is bounded by a ticket, a
pattern to copy and four verification commands, which is the shape Sonnet does
well. Opus is worth paying for exactly three things here: reading the ADR and
the existing ports to decide what the seam should be, judging a finding, and
catching the class of defect a passing test does not show. None of those are
the implementation.

So: `subagent_type` with **`model: "sonnet"`** for a migration batch, a sweep,
an adapter, a test suite. Reserve Opus for the spike that establishes a pattern
the other batches copy — khipu-private#143 was worth it, khipu-private#144 through khipu-private#148 are not — and for
review. If a Sonnet agent comes back confused about the seam rather than about
the code, that is the signal the ticket was underspecified, not that it needed a
bigger model.

**Parallelism is the other half.** khipu-private#144, khipu-private#145 and khipu-private#146 ran concurrently in git
worktrees and finished in the wall-clock of one. Batches with disjoint modules
should always run that way; tell each one which shared files the others are also
editing and to keep its additions to one delimited block, and merge by hand.

### Do not write a codemod for a mechanical sweep

**Hand-edit, with `tsc --noEmit` as the worklist.** The `await` sweep in khipu-private#174
touched 65 files and three successive codemods were written for it. Each
corrupted source and was reverted:

- a "tidy redundant parens" regex unwrapped `(await f(x)).y` into `await f(x).y`
  — balanced, so it parsed, and wrong
- a comment-skip heuristic tested `lstrip().startswith("*")`, so a prose line
  inside a block comment that began with a backtick was rewritten
- the call pattern `name\(` matched DECLARATIONS, producing
  `function (await foo(args))` in five files
- an AST version walking out from a diagnostic accepted any Promise-typed
  `Identifier`, and `ts.isExpression` says yes to a JSX attribute name and an
  object property name — giving `<Accounts (await accounts)={…}>`

Thirty files by hand is cheaper than the second codemod, and far cheaper than
the third. **If you are writing your second one, stop.** The rule that finally
worked was narrow AST tools for one shape each, plus hand-editing, with `tsc`
run after every pass.

**Error count going UP between passes means revert, not iterate.** Two of the
three were persisted through a round where the count rose, on the assumption
they were mid-convergence. They were not.

**A name-based sweep hits shadowed locals.** `inBase`, `stats`, `onboarding`
and `on` all exist as local test helpers AND as module exports here; wrapping by
name touched the wrong one four times. Only `tsc` found them.

**Commit a checkpoint before any sweep.** A revert loop written as
`for f in $(git diff --name-only); do … for k in $KEEP; …` deleted finished
work, because **zsh does not word-split an unquoted parameter expansion** — the
keep-list expanded as one word and matched nothing. Use an array, or `git
commit` first and reset to it.

### Verify a claim before you write it down, including in a commit message

Three over-claims in one day, all caught by someone else:

- a commit message said a test file left `scripts/pg-pending.txt`. It had not:
  the ratchet was regenerated BEFORE the change that made the file pass, and
  never again after.
- a comment called a `::int[]` cast load-bearing. Mutation showed `pg` sends the
  array untyped and Postgres infers the type from the compared column.
- a comment said widening `IMPORTER_OWNS` would turn the enrichment test red. It
  stayed green — there are two independent guards and either alone holds.

The discipline is the one § Reviewing already states, applied to prose: **if you
assert a failure mode, break it first.** A commit message is documentation and
is held to the same standard as a comment.

### Give the lane a deadline, and checkpoint before you need to

Six parallel lanes, five dead at exactly thirty minutes: that is the per-child
default when a workflow sets no `timeoutMs`. Four of the five were finished and
dying in verification, each holding its whole diff uncommitted. Set `timeoutMs`
for a migration lane, tell the child to commit as it goes, and checkpoint-commit
a dead lane's worktree before inspecting it. The recovery summary's `changed
tracked files: none` describes MANAGED worktrees and lies about hand-made ones.

### The second-codemod rule applies to merge tooling

**A conflict resolver is a codemod.** Six lanes each added a fenced block to the
same port files, so every conflict was additive and "keep both sides" was the
resolution. The fifteen-line script that did it decided a line was a separator
with `startswith("=======")` — and `src/domain/reporting.ts` is full of comment
banners that also begin with seven equals signs. It split a conflict at a BANNER
and truncated a method, surfacing as sixty syntax errors in a different file two
thousand lines away. Four merges were thrown away and redone rather than patched
forward, per the rule above. Match markers as EXACT lines, and refuse to write a
file that still holds one.

**Fencing is why the merge was cheap at all**, and it stops working where every
lane inserts at the SAME anchor: both adapter `index.ts` files take each new
repository just before the closing `};`, so git interleaved the blocks at shared
lines like `return row!; },`. There, apply each lane's diff as a patch and
hand-place the rejected hunks.

### Split one file between two lanes BY FUNCTION, and say so twice

`src/db/queries.ts` went to two concurrent lanes, `readGoals` to one and
`getFinanceData` to the other, and the halves met at zero `scope.db` sites with
no conflict, because both briefs named the split from their own side.

The cost to predict: the `readGoals` lane took a test off
`scripts/pg-pending.txt`, correctly reasoning its own migration had fixed the
test's subject. On that branch the test still imported the other lane's
unmigrated half, so `test:pg` failed with `1 file JOINED THE PENDING SET`.
**A ratchet line comes off in the merge where the claim becomes checkable, not
in the lane that made it true.**
