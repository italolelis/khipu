import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPattern, ruleMatches, SEED_RULES, STARTER_PACKS } from "@/lib/rules";
import { validateProposal } from "@/lib/ai/validate";
import { planAutoRules } from "@/lib/ai/auto-rules";
import type { StoredRule } from "@/domain/store";

/* ---------------------------------------------------------------------------
   A Rule's regular expression runs on the one event loop, over every
   transaction, on every import, edit and delete. `checkPattern` used to prove
   only that a pattern PARSES, so `/(a+)+$/` saved cleanly and the next sweep
   backtracked exponentially on any description ending in the wrong character.
   The pattern arrives from the reader, from a token holding `rules.write`, and
   from the categorisation model (whose prompt is built from imported merchant
   text), so the check cannot assume a friendly author.

   WHAT IS ASSERTED is the attack, not the mechanism: a pattern that backtracks
   catastrophically is refused when written, is never run when it is already
   stored, and a description of any length cannot make a permitted pattern slow.
--------------------------------------------------------------------------- */

const FAST_MS = 500;
const stored = (pattern: string, matchField = "description"): StoredRule =>
  ({ pattern, matchField, accountId: null } as StoredRule);
const tx = (description: string, counterparty: string | null = null) =>
  ({ description, counterparty, accountId: "a" });

function fast<T>(what: string, f: () => T): T {
  const t0 = performance.now();
  const out = f();
  const ms = performance.now() - t0;
  assert.ok(ms < FAST_MS, `${what} took ${Math.round(ms)}ms`);
  return out;
}

/** Each of these takes exponential time in the length of "aaaa…!" on V8's backtracking matcher. */
const CATASTROPHIC = [
  "/(a+)+$/",
  "/(a*)*b/",
  "/(a|aa)+$/",
  "/(a|a?)+$/",
  "/(.*a){20}/",
  "/^(\\w+\\s?)*$/",
  "/((a+)b?)+c/",
  "/(?:a+)+$/",
];

test("a pattern that backtracks catastrophically is refused when it is written", () => {
  for (const p of CATASTROPHIC) {
    const v = checkPattern(p);
    assert.equal(v.ok, false, `${p} was accepted`);
    assert.match(!v.ok ? v.reason : "", /backtrack|nested|repeat/i, p);
  }
});

test("a back-reference is refused, since its cost cannot be bounded", () => {
  assert.equal(checkPattern("/(a+)\\1$/").ok, false);
  assert.equal(checkPattern("/(?<x>a+)\\k<x>/").ok, false);
});

test("a regular expression longer than the cap is refused; a plain phrase may be longer", () => {
  assert.equal(checkPattern(`/${"a".repeat(300)}/`).ok, false);
  assert.equal(checkPattern("x".repeat(300)).ok, true);
  assert.equal(checkPattern("x".repeat(600)).ok, false);
});

test("a pattern with a pile of repeats is refused", () => {
  assert.equal(checkPattern("/a.*b.*c.*d/").ok, false);
  assert.equal(checkPattern("/a?a?a?a?a?a?a?a?a?a?b/").ok, false);
});

test("the patterns the app ships, and ordinary hand-written ones, are all accepted", () => {
  for (const r of SEED_RULES) assert.equal(checkPattern(r.pattern).ok, true, r.pattern);
  for (const p of [
    "/^amazon.*prime/i", "/(netflix|spotify)/i", "/\\bAMZN\\b/", "/market|cash sweep/i",
    "/^purchase of /i", "/^(buy|kauf|sell|verkauf|sparplan|trade)\\b/i", "/rewe\\s+\\d{4}/i",
    "/(\\d{3}-?){3}/", "Beispiel Lebensversicherung",
  ]) assert.equal(checkPattern(p).ok, true, p);
});

test("a stored catastrophic pattern is never run: it matches nothing, instantly", () => {
  const bait = `${"a".repeat(40)}!`;
  for (const p of CATASTROPHIC) {
    assert.equal(fast(p, () => ruleMatches(stored(p), tx(bait))), false, p);
  }
});

test("a permitted pattern cannot be made slow by a very long description", () => {
  const huge = "a".repeat(50_000);
  assert.equal(fast("two open-ended repeats", () => ruleMatches(stored("/a.*a.*b/"), tx(huge))), false);
  assert.equal(fast("one polynomial pattern per line", () =>
    ruleMatches(stored("/a*a*a?a?b/"), tx(huge))), false);
  assert.equal(fast("counterparty", () => ruleMatches(stored("/a+a+b/", "counterparty only"), tx("x", huge))), false);
});

test("an ordinary regex rule still matches", () => {
  assert.equal(ruleMatches(stored("/^amazon.*prime/i"), tx("AMAZON PRIME VIDEO 1234")), true);
  assert.equal(ruleMatches(stored("/(netflix|spotify)/i"), tx("x", "Spotify AB")), true);
  assert.equal(ruleMatches(stored("/^amazon.*prime/i"), tx("PAYPAL")), false);
});

test("a model's catastrophic proposal is blocked before it is offered", () => {
  const v = validateProposal(
    { pattern: "/(a+)+$/", category: "Food", bucket: "needs", confidence: "high", reasoning: "" } as never,
    [`${"a".repeat(40)}!`, "aaa"],
  );
  assert.equal(v.ok, false);
  assert.equal(v.severity, "block");
});

test("a model's catastrophic pattern cannot stall the auto-rule sweep", () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({
    id: i, description: `${"a".repeat(40)}!`, counterparty: null, accountId: "a", categoryId: null, amount: -5,
  }));
  const plan = fast("planAutoRules", () => planAutoRules({
    proposals: [{ pattern: "/(a+)+$/", category: "Food", confidence: "high", reasoning: "" }],
    categories: [{ id: "c1", name: "Food", bucket: "needs" }],
    transactions: rows,
    gap: new Set(rows.map((r) => r.id)),
    existingPatterns: new Set<string>(),
    threshold: "low",
  } as never));
  assert.equal(plan.write.length, 0, "nothing is written from it");
});

/* ---------------------------------------------------------------------------
   A GUARD THAT COUNTS SHAPES IS BEATEN BY THE SHAPES IT DOES NOT COUNT. The
   re-audit got past the first version twice: a chain of UNQUANTIFIED
   alternations (`(a|a)(a|a)…b`, each doubling the ways to fail) and a run of
   BOUNDED repeats (`a{0,50}` four times, which the open-ended count never saw),
   each taking seconds on one 256-character line.

   So this asserts the property, not a list: patterns are generated from the
   families that backtrack, growing until the check refuses them, and every one
   it ACCEPTS is matched against the worst text a reader can store. A guard that
   lets one slow pattern through fails here on that pattern.
--------------------------------------------------------------------------- */

/**
 * The slowest a pattern the editor accepts may take on one worst-case line. The
 * slowest one accepted measures about 95 ms (`MAX_MATCH_PATHS`); the rest is room
 * for a loaded machine. The guard this replaced accepted patterns taking seconds.
 */
const MATCH_BOUND_MS = 250;
/** The text a Rule's regex is matched against is cut to 256 characters, so this is the worst any row gets. */
const WORST_TEXT = "a".repeat(256);

const times = (s: string, k: number) => s.repeat(k);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Each family is ordered by growing cost, so a guard that lets one through is caught at its cheapest. */
const FAMILIES: Record<string, string[]> = {
  "unquantified alternations": range(1, 20).map((k) => `/${times("(a|a)", k)}b/`),
  "non-capturing alternations": range(1, 20).map((k) => `/${times("(?:a|a)", k)}b/`),
  "overlapping lengths": range(1, 20).map((k) => `/${times("(a|aa)", k)}b/`),
  "nested alternations": range(1, 14).map((k) => `/${times("((a|a)|a)", k)}b/`),
  "optional branch": range(1, 16).map((k) => `/${times("(a|a?)", k)}b/`),
  "top-level alternation": range(1, 10).map((k) => `/${times("a", k)}b|${times("a?", k)}b/`),
  "bounded repeats": [2, 3, 10, 50].flatMap((m) => range(1, 6).map((k) => `/${times(`a{0,${m}}`, k)}b/`)),
  "bounded classes": ["[ab]", "\\w", "."].flatMap((c) => range(1, 5).map((k) => `/${times(`${c}{1,40}`, k)}b/`)),
  "optionals": range(1, 8).map((k) => `/${times("a?", k)}b/`),
  "open repeat and alternations": range(1, 14).map((k) => `/a*${times("(a|a)", k)}b/`),
  "two open repeats and optionals": range(0, 6).map((k) => `/a*a*${times("a?", k)}b/`),
  "open repeats": range(1, 3).map((k) => `/${times(".*", k)}b/`),
  "lookahead": range(1, 16).map((k) => `/(?=${times("(a|a)", k)})a+b/`),
};

test("every pattern the editor accepts matches a worst-case line within the bound", () => {
  let accepted = 0;
  for (const [family, patterns] of Object.entries(FAMILIES)) {
    for (const p of patterns) {
      if (!checkPattern(p).ok) continue;
      accepted++;
      const t0 = performance.now();
      ruleMatches(stored(p), tx(WORST_TEXT));
      const ms = performance.now() - t0;
      assert.ok(ms < MATCH_BOUND_MS, `${family}: ${p} was accepted and took ${Math.round(ms)}ms`);
    }
  }
  assert.ok(accepted > 40, `only ${accepted} generated patterns were accepted; the property is not being exercised`);
});

test("the two shapes the re-audit used are refused, with a reason a reader can act on", () => {
  for (const p of [`/${times("(a|a)", 22)}b/`, `/${times("a{0,50}", 8)}b/`, `/${times("a{0,50}", 4)}b/`]) {
    const v = checkPattern(p);
    assert.equal(v.ok, false, `${p} was accepted`);
    assert.match(!v.ok ? v.reason : "", /too many ways|simplify|plain text/i, p);
  }
});

test("a stored pattern the new check refuses is skipped, not run and not thrown", () => {
  const p = `/${times("(a|a)", 20)}b/`; // the old guard accepted it: seconds here, hours at thirty groups
  assert.equal(fast(p, () => ruleMatches(stored(p), tx(WORST_TEXT))), false);
});

test("every starter-pack pattern is still accepted", () => {
  for (const pack of Object.values(STARTER_PACKS)) {
    for (const r of pack.rules) assert.equal(checkPattern(r.pattern).ok, true, r.pattern);
  }
});

test("a model's proposal in a shape the old guard missed is blocked before it runs over the corpus", () => {
  for (const pattern of [`/${times("(a|a)", 22)}b/`, `/${times("a{0,50}", 4)}b/`]) {
    const v = fast(pattern, () => validateProposal(
      { pattern, category: "Food", bucket: "needs", confidence: "high", reasoning: "" } as never,
      [WORST_TEXT, "aaa"],
    ));
    assert.equal(v.ok, false, pattern);
    assert.equal(v.severity, "block", pattern);
  }
});
