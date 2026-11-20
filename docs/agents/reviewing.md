# Reviewing a change, and when to stop

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a
> one-line pointer here. Moved because it applies only in a specific
> situation, not on every change — keeping it out of the always-loaded
> `AGENTS.md` trims context without losing a word of the reasoning.


**A review that costs more than the ticket has failed, even if every finding is
real.** One ticket in the Postgres epic — the storage port, the largest in it —
took **five** rounds of review findings and more tokens than the three tickets
either side of it combined. Every round found something true. The process was
still wrong, and the way it was wrong is worth writing down because it will
recur on the next wide refactor.

What actually went wrong, in order of cost:

1. **The axes were dispatched serially.** Standards came back, its findings were
   sent, the agent re-read a 34-file change and fixed them; then Spec came back
   and it re-read the same 34 files again. **Wait for every axis, then send ONE
   batch.** Two half-batches cost roughly twice one whole one, and the second
   arrives when the author has already rebuilt their mental model once.
2. **Nothing capped the rounds.** Five happened because nobody said four was too
   many. **One round of fixes per review.** What is not fixed in that pass
   becomes an issue against the branch, not another message.
3. **Findings were dispatched unsorted.** Eight standards findings went over in
   one message, four of them judgement calls about test-guard precision. **Send
   blockers; file the rest the moment you read them.** A blocker is: it can lose
   or corrupt data, it can break the isolation invariant, or it makes a check
   report success for the thing it cannot see. Everything else is an issue.
4. **The author offered to split the ticket and was overruled.** It was the
   biggest ticket in the epic and it knew that from the inside. **Take the
   split.** Over roughly fifteen files, or any change to a seam, prefer two
   tickets over one review of a monolith.
5. **"Prove it by breaking it" was asked for on every finding.** That discipline
   is why the real defects were caught, and it is too expensive to spend on a
   comment's wording. **Blockers get mutation-proof; judgement calls get a
   sentence.**
6. **Issues were filed from review reports without re-reading the branch**, so
   three were stale on arrival — the author had already fixed them. **Check the
   branch, then file.**

And the part that was right, so it does not get cut along with the rest: the
blocking findings in that epic were a repair tool that rewound sequences on a
live target, a port that let one user write into another's account, a test-run
guard that opened the real database for three spellings of one path, and a
harness that reported green for runs that proved nothing. None of those was
visible by reading. **Verify a claim by breaking the thing it rests on** — that
stays.

### Three failures that recurred often enough to be patterns

- **A hand-rolled scanner over source will report a file clean by losing its
  place in it.** Found five times in one day: a regex literal containing a quote
  blanked a server-action audit; an apostrophe inside a dollar-quoted string
  blanked a SQL identifier scan; an `existsSync` resolver made `@/db` resolve to
  a directory and stopped a walk silently. Use the real parser — `typescript` is
  already a dependency — or **refuse the construct you cannot lex**. A refusal is
  honest; a silent pass is not.
- **An anti-vacuity guard must assert the thing it depends on.** "More than three
  nodes in the graph" passes on a graph of unresolved specifiers. "This specific
  module resolved" does not.
- **A comment claiming a guarantee the code does not give is worse than no
  comment.** The next reader disproves the claim and deletes the rule. Three
  separate modules asserted they would "fail loudly" on a case where they
  silently passed.
