import { invalidate } from "@/lib/cache";
import type { Verdict } from "@/lib/category-tree";
import type { Scope } from "@/lib/scope";
import { isBrokerEvent } from "@/lib/text-match";
import { DESCRIPTION_MAX_CHARS } from "@/lib/input-bounds";
import type { StoredRule } from "@/domain/store";
import type { RuleAuthor } from "@/domain/rules";
import type { Transaction } from "@/domain/transactions";

/* ---------------------------------------------------------------------------
   Categorisation rules.

   A rule matches a transaction's description or counterparty and either assigns
   a category or marks the row as an internal transfer. Rules are applied in
   priority order (low number wins) and the first match stops the search.

   Two invariants keep this safe to re-run over history:
     - a manually-set category is never overwritten by a rule
     - matching is pure, so re-applying the same rules is deterministic
--------------------------------------------------------------------------- */

/**
 * THE TWO PRIORITIES A RULE IS WRITTEN WITH, and why they differ. A low number
 * wins and the first match stops the search, so the READER'S Rule (50, the value
 * every Rule made from the screen has carried since `createRuleFromTransaction`)
 * outranks a MODEL's (60, ADR-0031: "the reader's Rule outranks the model's").
 * The gap is the whole mechanism; the exact numbers only need to keep the order.
 */
export const READER_RULE_PRIORITY = 50;
export const MODEL_RULE_PRIORITY = 60;

export type Matchable = {
  description: string;
  counterparty?: string | null;
  accountId: string;
  /** The row is a share leg. The importer has an ISIN here, a stored row an id; presence is the fact. */
  securityId?: string | null;
  /** The row's share-movement kind (`trade` | `transfer`), when its source said. */
  movement?: string | null;
};

/* ---------------------------------------------------------------------------
   A SPENDING RULE MUST NOT REACH A BROKER'S OWN ROWS.

   A global rule for a spending Category — "Rent", "Groceries" — is a pattern
   over words, and a broker's rows are full of words: a depot line is "Buy
   <fund name>", a dividend is "Dividend <fund name>", a fund called "Real Estate
   Income" matches a rent rule. A pattern approved for a bank statement then
   filed a share trade as spending, and every month's cashflow carried money that
   had only changed shape.

   So a rule whose Category sits in the `fixed` or `variable` bucket, and which
   is not scoped to one account, never applies to

     - a row with a security or a share movement, whichever account it is in, or
     - a broker booking recognised by its description (fees, sweeps, conversions).

   THE GUARD SKIPS THE RULE AND LETS THE SEARCH CARRY ON; it does not stop it.
   The global rules that DO belong to broker rows are `invest` or `income`
   (`/Dividend/i`, `/BUY/i`) and must keep applying, so they are never guarded —
   and a lower-priority one still gets its turn after a guarded rule was passed.
   An account-scoped rule is exempt too: the reader pointed it at that account on
   purpose.

   IT LIVES IN `applyRules` BECAUSE THREE SWEEPS CALL IT — the importer,
   `reapplyRules` and `ruleDrift` — and a guard added to one of them would let the
   others disagree about what a rule moves, which is the disagreement `ruleDrift`
   exists to count. The third parameter is REQUIRED for the same reason: a caller
   must say what it knows rather than forget to.
--------------------------------------------------------------------------- */

/** What `applyRules` needs to know that a rule and a row do not say. */
export type RuleGuard = {
  /** A category id's bucket. A rule whose category is absent is not guarded. */
  bucketOf: ReadonlyMap<string, string>;
};

/** The buckets a broker's own rows are never spending in. */
const GUARDED_BUCKETS: ReadonlySet<string> = new Set(["fixed", "variable"]);

export function ruleGuard(categories: ReadonlyArray<{ id: string; bucket: string }>): RuleGuard {
  return { bucketOf: new Map(categories.map((c) => [c.id, c.bucket])) };
}

/** `ruleGuard` over what this scope holds. */
export async function readRuleGuard(scope: Scope): Promise<RuleGuard> {
  return ruleGuard(await scope.store.reports.categoryRows());
}

function guarded(rule: StoredRule, tx: Matchable, guard: RuleGuard): boolean {
  if (!rule.categoryId || rule.accountId) return false;
  const bucket = guard.bucketOf.get(rule.categoryId);
  if (!bucket || !GUARDED_BUCKETS.has(bucket)) return false;
  return !!tx.securityId || !!tx.movement || isBrokerEvent(tx.description);
}

export type RuleHit = { ruleId: number; categoryId: string | null; marksInternal: boolean };

/* ---------------------------------------------------------------------------
   WHICH FIELD A RULE LOOKS AT, AND WHY THE DEFAULT CHANGED.

   `matchField` used to mean "description" for anything that was not explicitly
   "counterparty", and everything that creates a rule — the transaction UI, the
   AI proposals, the seed set — wrote "description". That is wrong for a whole
   class of bank, and wrong invisibly.

   A bunq or ING row puts the MERCHANT in `counterparty` and a reference string
   in `description`:

     counterparty  Beispiel Lebensversicherung AG
     description   000000000001 BLV LEBENSVERS. / 01.07.2026 100,00

   So a rule for "Beispiel Lebensversicherung" — offered by the UI, which
   shows the merchant, and accepted by the user — matched nothing at all. No
   error, no warning: the transaction simply stayed uncategorised and the
   ruleset grew another entry that would never fire. Months of a €100
   monthly pension contribution sat in Uncategorised behind a rule that
   correctly named it.

   "description" and "counterparty" now BOTH mean "look at both, prefer to
   match rather than miss". A rule that has to be narrow can say "description
   only" or "counterparty only" explicitly.
--------------------------------------------------------------------------- */

function haystacks(rule: StoredRule, tx: Matchable): string[] {
  if (rule.matchField === "description only") return [tx.description ?? ""];
  if (rule.matchField === "counterparty only") return [tx.counterparty ?? ""];
  return [tx.description ?? "", tx.counterparty ?? ""];
}

/* ---------------------------------------------------------------------------
   A REGULAR EXPRESSION RUNS ON THE ONE EVENT LOOP, OVER EVERY TRANSACTION.

   `/(a+)+$/` is a valid pattern, so `checkPattern` used to save it, and the next
   import, edit or delete then backtracked exponentially on any description that
   ended in the wrong character, blocking every user of the instance until the
   Rule was found. The author is not always the reader: a token holding
   `rules.write` writes them, and so does the categorisation model, whose prompt
   is built from imported merchant text.

   FOUR LIMITS, AND WHY NOT A LINEAR-TIME ENGINE. RE2 would remove the problem at
   its root, and it is a native dependency this project has declined elsewhere for
   the same reason as `better-sqlite3` (the install is `--omit=optional`). So the
   cost is bounded instead, in four independent places:

     1. LENGTH of the pattern;
     2. SHAPE: a group that repeats (or is repeated many times) while holding a
        quantifier or an alternation is the construction exponential backtracking
        needs, and a back-reference has no bound at all, so both are refused;
     3. INPUT: only the first MAX_MATCH_TEXT characters of a description are
        matched, so a polynomial pattern is polynomial in a number somebody who
        controls the text cannot grow. A real bank description is far shorter;
     4. PATHS: how many ways the pattern can match any prefix of a 256-character
        line, summed over every place a match can start (`matchPaths`). That is
        the work a backtracking matcher does on a line it finally rejects, and
        it is held under MAX_MATCH_PATHS.

   THE FOURTH IS THE ONE THAT HOLDS; the counts before it give clearer reasons.
   The first version stopped at counting shapes (open-ended repeats, quantifiers,
   repeated groups), and a re-audit walked past it twice with shapes it did not
   count: a chain of UNQUANTIFIED alternations, `(a|a)(a|a)…b`, each doubling the
   ways to fail, and a run of BOUNDED repeats, `a{0,50}` four times over, which
   the open-ended count never saw and which took 26 s on one line. A rule per
   shape invites the next shape, so the path count measures the thing itself.

   It is a GENERATING POLYNOMIAL over match length: an atom is `x`, a sequence
   multiplies, an alternation adds (every branch assumed to match: the text is
   the attacker's, so they get to choose it), a quantifier sums the powers of
   its body, a lookaround is a zero-width factor carrying all of its inner ways.
   Truncated at the 256 characters the matcher reads, so `a*a*` costs what two
   repeats sharing 256 characters cost, not 257 squared. It over-counts (it
   cannot see that `cat|dog` never both match), and that is the right side to
   err on. Rejected alternatives: a stricter subset (no alternation in a group,
   say) refuses `(netflix|spotify)`, which readers write; a time-bounded match
   needs a worker per test or a V8 flag, and no runtime flag is allowed.

   THE MATCHER APPLIES THE SAME TEST AS THE EDITOR. A Rule stored before these
   limits existed is not run: it matches nothing, like a malformed one, which is
   the matcher's standing way of forgiving a bad Rule so an import never breaks.
   `checkPattern` is where it is refused with a reason.
--------------------------------------------------------------------------- */

/** A regular expression's source, in characters. Hand-written merchant patterns are tens; this is generous. */
export const MAX_REGEX_SOURCE_CHARS = 200;
/** A plain phrase. A transaction's description may be this long (`DESCRIPTION_MAX_CHARS`), and a Rule made from one is its text. */
export const MAX_PLAIN_PATTERN_CHARS = DESCRIPTION_MAX_CHARS;
/** How much of a description a regular expression reads. Bank descriptions run to about 140 characters. */
export const MAX_MATCH_TEXT_CHARS = 256;
/**
 * Open-ended repeats (`*`, `+`, `{n,}`) a pattern may hold. Cost grows as the text
 * length to this power plus one: measured at 256 characters, three of them took
 * 1.7 s on one adversarial line, two take milliseconds.
 */
export const MAX_OPEN_REPEATS = 2;
/** Quantifiers of any kind (`?` included, each doubles the ways to match). Real patterns hold a handful. */
export const MAX_QUANTIFIERS = 8;
/** A bounded repeat counts as open-ended above this, and a group repeated this often or more counts as repeating. */
const LARGE_REPEAT = 4;
/**
 * The most backtracking paths (`matchPaths`) a pattern may have on one line. Two
 * open-ended repeats over the whole line, `a*a*b`, the most `MAX_OPEN_REPEATS`
 * promised, come to 2.83 million and take about 27 ms; the budget sits just
 * above, so what that cap allowed still passes and nothing costlier does.
 * Measured on V8 at 6 to 32 ns a path depending on shape (alternations of
 * different lengths, `(a|aa)`, are the dearest), so the slowest pattern it
 * admits takes about 95 ms on the worst line.
 */
export const MAX_MATCH_PATHS = 3_000_000;

/** The slash form, `/source/flags`, or null for a plain phrase. */
function regexForm(p: string): { source: string; flags: string } | null {
  if (!(p.startsWith("/") && p.lastIndexOf("/") > 0)) return null;
  const end = p.lastIndexOf("/");
  return { source: p.slice(1, end), flags: p.slice(end + 1) || "i" };
}

type Quantifier = { length: number; repeats: boolean; open: boolean; counts: boolean; min: number; max: number };

/** The quantifier starting at `i`, or null when the character there is not one. */
function quantifierAt(src: string, i: number): Quantifier | null {
  const c = src[i];
  if (c === "*" || c === "+") {
    return { length: 1, repeats: true, open: true, counts: true, min: c === "+" ? 1 : 0, max: Infinity };
  }
  if (c === "?") return { length: 1, repeats: false, open: false, counts: true, min: 0, max: 1 };
  if (c !== "{") return null;
  const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(src.slice(i, i + 24));
  if (!m) return null; // a literal brace
  const min = Number(m[1]);
  const max = m[2] ? (m[3] === "" ? Infinity : Number(m[3])) : min;
  return {
    length: m[0].length,
    repeats: max >= LARGE_REPEAT,
    open: max === Infinity || max > 50,
    counts: max > 1 || min !== max,
    min,
    max,
  };
}

/* ---------------------------------------------------------------------------
   THE PATTERN AS TOKENS. Both checks below read the same source the same way, so
   the reading is done once: a group's own syntax (`(?:`, `(?=`, `(?<name>`) is
   consumed here, so a `?` in it is never mistaken for a quantifier. Groups are
   not matched up; each check keeps its own stack.
--------------------------------------------------------------------------- */

type Token =
  /** One character (`width` 1) or an anchor that matches between them (0). */
  | { kind: "atom"; width: 0 | 1 }
  | { kind: "backref" }
  | { kind: "open"; zeroWidth: boolean }
  | { kind: "close" }
  | { kind: "alt" }
  | { kind: "quantifier"; q: Quantifier };

function regexTokens(src: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < src.length;) {
    const c = src[i]!;
    if (c === "\\") {
      const n = src[i + 1] ?? "";
      if (/[1-9]/.test(n) || n === "k") tokens.push({ kind: "backref" });
      i += 2;
      if (n === "x") i += 2;
      else if (n === "c") i += 1;
      else if ((n === "u" || n === "p" || n === "P") && src[i] === "{") { const e = src.indexOf("}", i); i = e < 0 ? src.length : e + 1; }
      else if (n === "u") i += 4;
      tokens.push({ kind: "atom", width: n === "b" || n === "B" ? 0 : 1 });
      continue;
    }
    if (c === "[") {
      i++; if (src[i] === "^") i++;
      while (i < src.length && src[i] !== "]") i += src[i] === "\\" ? 2 : 1;
      tokens.push({ kind: "atom", width: 1 }); i++; continue;
    }
    if (c === "(") {
      i++;
      /* THE `?` OF `(?:`, `(?=`, `(?<name>` BELONGS TO THE GROUP SYNTAX, not to a quantifier. */
      let zeroWidth = false;
      if (src[i] === "?") {
        i++;
        if (src[i] === "<" && src[i + 1] !== "=" && src[i + 1] !== "!") {
          const gt = src.indexOf(">", i); i = gt < 0 ? src.length : gt + 1;
        } else if (src[i] === "<") { zeroWidth = true; i += 2; }
        else { zeroWidth = src[i] === "=" || src[i] === "!"; i++; }
      }
      tokens.push({ kind: "open", zeroWidth });
      continue;
    }
    if (c === ")") { tokens.push({ kind: "close" }); i++; continue; }
    if (c === "|") { tokens.push({ kind: "alt" }); i++; continue; }
    const q = quantifierAt(src, i);
    if (q) {
      tokens.push({ kind: "quantifier", q });
      i += q.length;
      if (src[i] === "?") i++; // lazy
      continue;
    }
    tokens.push({ kind: "atom", width: c === "^" || c === "$" ? 0 : 1 });
    i++;
  }
  return tokens;
}

/**
 * What the pattern's SHAPE rules out, or null: a back-reference, a repeated group
 * that itself repeats or branches, and more quantifiers than real patterns hold.
 * Null too for an unbalanced pattern, which the constructor refuses with its own
 * message.
 */
function shapeProblem(tokens: readonly Token[]): string | null {
  /** Whether a group, or anything nested in it, holds a quantifier or an alternation. */
  type Group = { quant: boolean; alt: boolean };
  const stack: Group[] = [{ quant: false, alt: false }];
  const top = () => stack[stack.length - 1]!;
  let open = 0;
  let quantifiers = 0;
  let closed: Group | null = null; // the group that ended just before this token
  for (const t of tokens) {
    switch (t.kind) {
      case "backref":
        return "A back-reference (like \\1) cannot be matched safely; spell the text out.";
      case "open":
        stack.push({ quant: false, alt: false }); closed = null; break;
      case "close": {
        if (stack.length === 1) return null; // unbalanced: the constructor says so
        const g = stack.pop()!;
        top().quant ||= g.quant; top().alt ||= g.alt;
        closed = g; break;
      }
      case "alt":
        top().alt = true; closed = null; break;
      case "quantifier": {
        const { q } = t;
        if (closed && q.repeats && (closed.quant || closed.alt)) {
          return "That pattern can backtrack catastrophically: a repeated group that itself repeats or " +
            "branches, like (a+)+ or (a|b)*. Simplify it, or use plain text.";
        }
        if (q.counts) {
          top().quant = true;
          if (++quantifiers > MAX_QUANTIFIERS) {
            return `That pattern has too many repeats (*, +, ? or {n,m}); at most ${MAX_QUANTIFIERS}.`;
          }
        }
        if (q.open && ++open > MAX_OPEN_REPEATS) {
          return `That pattern has too many open-ended repeats (*, + or {n,}); at most ${MAX_OPEN_REPEATS}.`;
        }
        closed = null; break;
      }
      case "atom":
        closed = null; break;
    }
  }
  return null;
}

/* ---------------------------------------------------------------------------
   THE PATH COUNT. A polynomial is the number of ways to match each length, as a
   dense array indexed by length and cut at the line the matcher reads: a way to
   match more than MAX_MATCH_TEXT_CHARS characters can never be tried.
--------------------------------------------------------------------------- */

/** `ways[n]` is the number of ways to match exactly `n` characters, up to the line the matcher reads. */
type Ways = Float64Array;

/** No way to match anything. */
const noWays = (): Ways => new Float64Array(MAX_MATCH_TEXT_CHARS + 1);

/** Exactly one way to match, consuming `length` characters. */
const oneWayOf = (length: number): Ways => { const w = noWays(); w[length] = 1; return w; };

/** One thing or the other: an alternation's branches. */
function eitherWays(a: Ways, b: Ways): Ways {
  const out = noWays();
  for (let i = 0; i <= MAX_MATCH_TEXT_CHARS; i++) out[i] = a[i]! + b[i]!;
  return out;
}

/** One thing matched after another: every way of the first, then every way of the second. */
function thenWays(a: Ways, b: Ways): Ways {
  const out = noWays();
  const bs: number[] = [];
  for (let j = 0; j <= MAX_MATCH_TEXT_CHARS; j++) if (b[j]) bs.push(j);
  for (let i = 0; i <= MAX_MATCH_TEXT_CHARS; i++) {
    const ai = a[i]!;
    if (!ai) continue; // skip zeros: Infinity × 0 is NaN, and NaN would compare as "within budget"
    for (const j of bs) { if (i + j > MAX_MATCH_TEXT_CHARS) break; out[i + j] += ai * b[j]!; }
  }
  return out;
}

/** A body matched between `min` and `max` times: the sum of its powers. */
function repeated(body: Ways, min: number, max: number): Ways {
  if (max <= 0) return oneWayOf(0);
  /* A body that can match nothing, repeated, has ways the engine cuts off by a
     rule of its own; not worth modelling for a merchant pattern. Unbounded. */
  if (body[0]! > 0 && max > 1) return noWays().fill(Infinity);
  let first = oneWayOf(0);
  for (let k = 0; k < min && first.some(Boolean); k++) first = thenWays(first, body);
  // 1 + B + B² + … + B^(max−min), by Horner. Each round adds terms one body-length
  // longer, so after MAX_MATCH_TEXT_CHARS rounds nothing below the cut changes.
  let tail = oneWayOf(0);
  for (let k = 0; k < Math.min(max - min, MAX_MATCH_TEXT_CHARS); k++) tail = eitherWays(oneWayOf(0), thenWays(body, tail));
  return thenWays(first, tail);
}

/** Every way of a lookaround, at length zero: it consumes nothing. */
function allAtZero(ways: Ways): Ways {
  const out = noWays();
  out[0] = ways.reduce((sum, v) => sum + v, 0);
  return out;
}

/** Backtracking work on one line the pattern rejects: each length's ways, at every start that leaves room for it. */
function linePaths(ways: Ways): number {
  let paths = 0;
  for (let len = 0; len <= MAX_MATCH_TEXT_CHARS; len++) if (ways[len]) paths += ways[len]! * (MAX_MATCH_TEXT_CHARS - len + 1);
  return paths;
}

/**
 * The backtracking paths the pattern can take on one line it rejects, or null for
 * an unbalanced pattern (the constructor refuses it).
 */
function matchPaths(tokens: readonly Token[]): number | null {
  /* `done` holds the finished branches of the group, `seq` the current branch up
     to its last item, `last` that item, still open to a quantifier. */
  type Frame = { zeroWidth: boolean; done: Ways; seq: Ways; last: Ways };
  const frame = (zeroWidth: boolean): Frame =>
    ({ zeroWidth, done: noWays(), seq: oneWayOf(0), last: oneWayOf(0) });
  const stack: Frame[] = [frame(false)];
  const top = () => stack[stack.length - 1]!;
  /** A new item starts: the previous one can no longer be quantified, so it joins the branch. */
  const item = (ways: Ways) => { const f = top(); f.seq = thenWays(f.seq, f.last); f.last = ways; };
  const branch = (f: Frame) => eitherWays(f.done, thenWays(f.seq, f.last));
  for (const t of tokens) {
    switch (t.kind) {
      case "atom": case "backref":
        item(oneWayOf(t.kind === "atom" ? t.width : 1)); break;
      case "open":
        item(oneWayOf(0)); // the group's own ways arrive when it closes
        stack.push(frame(t.zeroWidth)); break;
      case "close": {
        if (stack.length === 1) return null;
        const f = stack.pop()!;
        const inner = branch(f);
        /* A lookaround consumes nothing, but every way inside it is tried each
           time the outer match reaches it. */
        top().last = f.zeroWidth ? allAtZero(inner) : inner;
        break;
      }
      case "alt": {
        const f = top(); f.done = branch(f); f.seq = oneWayOf(0); f.last = oneWayOf(0); break;
      }
      case "quantifier":
        top().last = repeated(top().last, t.q.min, t.q.max); break;
    }
  }
  if (stack.length !== 1) return null;
  return linePaths(branch(top()));
}

/**
 * Why a regular expression's source is unsafe to run, or null. Conservative on
 * purpose: it refuses some harmless patterns (`(a|b)+`) because the editor can
 * say so and the author can rewrite them, and a miss would cost every user a hang.
 */
function regexProblem(src: string): string | null {
  if (src.length > MAX_REGEX_SOURCE_CHARS) {
    return `A regular expression is at most ${MAX_REGEX_SOURCE_CHARS} characters; this one is ${src.length}.`;
  }
  const tokens = regexTokens(src);
  const shape = shapeProblem(tokens);
  if (shape) return shape;
  const paths = matchPaths(tokens);
  if (paths === null) return null; // unbalanced: the constructor says so
  // `!(<=)` so a NaN, which no comparison passes, is refused rather than waved through.
  if (!(paths <= MAX_MATCH_PATHS)) {
    return "That pattern can match the same text in too many ways, so one long description could " +
      "stall every import: usually a run of alternations like (a|b)(a|b)… or of repeats like " +
      "a{0,50}a{0,50}. Simplify it, or use plain text.";
  }
  return null;
}

/* Compiled once per pattern: an import tests every Rule against every row, and
   building the RegExp each time was most of what `ruleMatches` cost. Bounded so a
   stream of one-off patterns (the editor's live check) cannot grow it. */
const COMPILED = new Map<string, RegExp | null>();
/** The most compiled patterns kept. A round figure that was chosen, not measured: an import tests every
 *  Rule of a reader (hundreds at the most) and the editor's live check adds one-offs, so 2,000 holds the
 *  Rules of several readers in this process with room over. The map is MODULE-LEVEL, so it is shared by
 *  every request and every user. Its memory is bounded by this cap times a key (a pattern, at most
 *  `MAX_PLAIN_PATTERN_CHARS` where a Rule is written) and one RegExp: about a megabyte at the limit.
 *  At the limit it is emptied and refills, rather than growing. */
const COMPILED_LIMIT = 2_000;

/**
 * The RegExp for a slash-form pattern, or null when it is malformed OR unsafe.
 * Null is how the matcher forgives a bad Rule; `checkPattern` says why.
 */
function compileRegex(p: string): RegExp | null {
  const hit = COMPILED.get(p);
  if (hit !== undefined) return hit;
  const form = regexForm(p);
  let re: RegExp | null = null;
  if (form && regexProblem(form.source) === null) {
    try { re = new RegExp(form.source, form.flags); } catch { re = null; }
  }
  if (COMPILED.size >= COMPILED_LIMIT) COMPILED.clear();
  COMPILED.set(p, re);
  return re;
}

/**
 * One pattern as a predicate over text: the same decision `ruleMatches` makes,
 * for callers that test a pattern against bare strings (the model's proposals
 * are checked against the corpus this way).
 */
export function patternMatcher(pattern: string): (text: string) => boolean {
  if (regexForm(pattern)) {
    const re = compileRegex(pattern);
    if (!re) return () => false; // a malformed or unsafe pattern must not break the whole import
    return (text) => {
      re.lastIndex = 0; // a `g` or `y` flag keeps state between calls, and this RegExp is shared
      return re.test(text.slice(0, MAX_MATCH_TEXT_CHARS));
    };
  }
  const needle = pattern.toLowerCase();
  return (text) => text.toLowerCase().includes(needle);
}

export function ruleMatches(rule: StoredRule, tx: Matchable): boolean {
  if (rule.accountId && rule.accountId !== tx.accountId) return false;
  const matches = patternMatcher(rule.pattern);
  return haystacks(rule, tx).filter(Boolean).some(matches);
}

/** 0 for the reader's Rules, 1 for the model's. The hand-set Category sits above both: callers skip `manualCategory` rows. */
export const authorRank = (r: Pick<StoredRule, "author">): number => (r.author === "model" ? 1 : 0);

export function applyRules(rules: readonly StoredRule[], tx: Matchable, guard: RuleGuard): RuleHit | null {
  /* ADR-0031: every reader Rule outranks every model Rule, then priority within
     each. A model's priority 1 must not beat a reader's priority 90. */
  const ordered = [...rules].sort((a, b) => authorRank(a) - authorRank(b) || a.priority - b.priority);
  for (const r of ordered) {
    if (ruleMatches(r, tx) && !guarded(r, tx, guard)) {
      return { ruleId: r.id, categoryId: r.categoryId, marksInternal: r.marksInternal };
    }
  }
  return null;
}

export type SeedRule = {
  pattern: string; category?: string; bucket?: string; marksInternal?: boolean;
  priority?: number; note?: string;
};

/**
 * STRUCTURAL rules. These ship to everyone, because they are not about
 * merchants at all — they are about what a row MEANS.
 *
 * Nothing here names a shop, a bank or a provider. That is deliberate: an
 * earlier version seeded one person's landlord, childminder, insurer and local
 * café, which is useless to a second user and quietly discloses the first. The
 * long tail of merchant rules is not something to guess up front — it is what
 * the rule suggester learns from real data, one approved decision at a time.
 */
export const SEED_RULES: SeedRule[] = [
  // Securities trades convert cash into an asset — net worth is unchanged, so
  // they are NOT spending. Highest priority so nothing else can claim them: a
  // savings-plan execution counted as consumption would wreck both the savings
  // rate and the discretionary figure.
  // `[ _]?`: Trade Republic's own type is `SAVINGS_PLAN`, and the adapter labels the row with it.
  { pattern: "/^(buy|sell|trade|kauf|verkauf|savings[ _]?plan|sparplan|compra|venda)\\b/i",
    marksInternal: true, priority: 1,
    note: "Securities trade — asset conversion, not expenditure." },

  // Dividends and interest are income, and they are numerous: a broker's full
  // payment history is hundreds of small credits. Categorising them keeps the
  // uncategorised queue meaningful instead of drowning it.
  { pattern: "/^(dividend|interest|dividendo|juros|zins)\\w*\\b/i",
    category: "Investment income", bucket: "invest", priority: 5,
    note: "Distribution received — income, never expenditure." },
];

/**
 * Optional starter packs, offered per country during setup and never installed
 * automatically.
 *
 * These ARE merchant rules, so they are only right for someone in that market.
 * Offering them beats both extremes: shipping them globally mislabels a
 * stranger's transactions, and shipping nothing means every user hand-builds
 * the same twenty obvious rules. The user picks, and can edit afterwards.
 */
export const STARTER_PACKS: Record<string, { label: string; rules: SeedRule[] }> = {
  DE: {
    label: "Germany — common merchants and utilities",
    rules: [
      { pattern: "/\\bmiete\\b/i", category: "Rent", bucket: "fixed", priority: 20 },
      { pattern: "/rundfunk|gez\\b/i", category: "Utilities & telecom", bucket: "fixed", priority: 20 },
      { pattern: "/telekom|vodafone|o2\\b|1und1|1&1/i", category: "Utilities & telecom", bucket: "fixed", priority: 20 },
      { pattern: "/stadtwerke|vattenfall|eon\\b|e\\.on/i", category: "Utilities & telecom", bucket: "fixed", priority: 20 },
      { pattern: "/haftpflicht|versicherung/i", category: "Insurance", bucket: "fixed", priority: 22 },
      { pattern: "/\\bkita\\b|kindergarten/i", category: "Childcare", bucket: "fixed", priority: 20 },
      { pattern: "/deutsche ?bahn|\\bbvg\\b|\\bhvv\\b|\\bmvg\\b/i", category: "Transit", bucket: "fixed", priority: 22 },
      { pattern: "/rewe|lidl|aldi|kaufland|edeka|penny|netto|dm[- ]drogerie|rossmann/i",
        category: "Groceries & drugstore", bucket: "variable", priority: 30 },
      { pattern: "/apotheke/i", category: "Health & pharmacy", bucket: "variable", priority: 30 },
      { pattern: "/girocard|monatsgeb(ü|ue)hr|kontof(ü|ue)hrung/i",
        category: "Banking & card fees", bucket: "fixed", priority: 25 },
    ],
  },
  BR: {
    label: "Brazil — common merchants and utilities",
    rules: [
      { pattern: "/alugu?el/i", category: "Rent", bucket: "fixed", priority: 20 },
      { pattern: "/\\bvivo\\b|\\btim\\b|claro|oi fibra/i", category: "Utilities & telecom", bucket: "fixed", priority: 20 },
      { pattern: "/enel|light\\b|cemig|copel|sabesp|energia/i", category: "Utilities & telecom", bucket: "fixed", priority: 20 },
      { pattern: "/condom(í|i)nio/i", category: "Housing costs", bucket: "fixed", priority: 20 },
      { pattern: "/ifood|rappi|restaurante/i", category: "Dining & delivery", bucket: "variable", priority: 35 },
      { pattern: "/p(ã|a)o de a(ç|c)(ú|u)car|carrefour|assa(í|i)|extra\\b|mercado/i",
        category: "Groceries", bucket: "variable", priority: 30 },
      { pattern: "/drogasil|drogaria|farm(á|a)cia/i", category: "Health & pharmacy", bucket: "variable", priority: 30 },
      { pattern: "/uber|99app|99 ?pop/i", category: "Transport (variable)", bucket: "variable", priority: 35 },
    ],
  },
  GLOBAL: {
    label: "International brands — streaming, travel, retail",
    rules: [
      { pattern: "/netflix|spotify|disney\\+|youtube ?premium/i",
        category: "Subscriptions & digital", bucket: "variable", priority: 35 },
      { pattern: "/amazon|amzn/i", category: "Shopping & retail", bucket: "variable", priority: 35 },
      { pattern: "/booking\\.com|airbnb|expedia|hotel\\b/i", category: "Travel", bucket: "variable", priority: 35 },
      { pattern: "/\\buber\\b|\\blyft\\b|bolt\\.eu/i", category: "Transport (variable)", bucket: "variable", priority: 35 },
      { pattern: "/paypal/i", category: "Uncategorised — PayPal", bucket: "variable", priority: 90,
        note: "PayPal hides the real merchant. Flagged so it is reviewed, not silently bucketed." },
    ],
  },
};


/* ---------------------------------------------------------------------------
   Editing them, which for a long time was not possible at all.

   A rule could be created from a transaction row and that was the whole of it:
   no edit, no delete, and a settings screen that said "edit with `npm run
   rules`" — a script offering `add` and `apply` and nothing else. So a pattern
   typed slightly wrong was permanent short of opening the database, and the
   only recorded way to fix one was to add a second rule at a lower priority.

   EVERY WRITE HERE OWES A RE-RUN OF THE RULESET, because a rule is retroactive
   by definition: it applies to every transaction already imported, not just the
   next one. Saving without re-running is the CLI's two-step, and the second
   step is the one people forget — leaving a screen that shows a rule which
   appears to do nothing. The caller runs `refile` (`./refile.ts`), which this
   module cannot import without a cycle through netting.
--------------------------------------------------------------------------- */

export type RuleDraft = {
  pattern: string;
  categoryId: string | null;
  priority: number;
  marksInternal: boolean;
  matchField?: string;
  accountId?: string | null;
  /** Left out on an edit so the stored author stays; a create takes the column default (reader). */
  author?: RuleAuthor;
  confirmed?: boolean;
};

/**
 * ONE TYPE, NOT TWO. This was `PatternCheck` and the tree module's identical
 * shape was `Verdict` — written in two worktrees a week apart, structurally the
 * same, and both meaning "yes, or no and here is the sentence to show". Two
 * names for one idea is how two call sites end up handling it two ways.
 */
export type { Verdict } from "@/lib/category-tree";

/**
 * Does the winning Rule flag this row internal? Only where nobody else has said
 * anything about it: an author's flag stays theirs, and so does a row filed by
 * hand. Netting writes the flag; `ruleDrift` asks the same question to count it.
 */
export function takesRuleFlag(
  hit: RuleHit | null, row: Pick<Transaction, "isInternal" | "internalReason" | "manualCategory">,
): boolean {
  return !!hit?.marksInternal && !row.isInternal && row.internalReason === null && !row.manualCategory;
}

/**
 * Is this pattern one the matcher can actually use?
 *
 * THE MATCHER WILL NOT TELL YOU. `matches()` catches a malformed regex and
 * returns false, deliberately, so a single bad rule cannot break a whole
 * import. That is right there and wrong in an editor: a typo would save
 * cleanly, match nothing for ever, and be indistinguishable on screen from a
 * rule whose merchant simply has not appeared yet. So this refuses what the
 * matcher forgives, and it is the only place the two disagree on purpose.
 */
export function checkPattern(pattern: string): Verdict {
  const p = pattern.trim();
  if (!p) return { ok: false, reason: "A pattern cannot be empty — it would match every transaction." };

  const form = regexForm(p);
  if (form) {
    const unsafe = regexProblem(form.source);
    if (unsafe) return { ok: false, reason: unsafe };
    try {
      new RegExp(form.source, form.flags);
    } catch (e) {
      return {
        ok: false,
        reason: `That is not a valid regular expression: ${e instanceof Error ? e.message : "it could not be parsed"}.`,
      };
    }
  } else if (p.length > MAX_PLAIN_PATTERN_CHARS) {
    return { ok: false, reason: `A pattern is at most ${MAX_PLAIN_PATTERN_CHARS} characters; this one is ${p.length}.` };
  }
  return { ok: true };
}

export function listRules(scope: Scope): Promise<StoredRule[]> {
  /* THE REPOSITORY'S ORDER IS INSERTION ORDER, ON PURPOSE. `applyRules` sorts
     by priority itself, because it is handed the list once and applies it to
     twelve thousand rows; `src/domain/rules.ts` § list argues why an
     `ORDER BY priority` in the query would look like the guarantee and get that
     sort deleted. The settings table sorts for display. */
  return scope.store.rules.list();
}

/**
 * How many transactions the ruleset would move if it were run right now.
 *
 * A READ, AND IT IS NOT USUALLY ZERO. The CLI's second step — `npm run rules --
 * apply` — was always separate and always forgettable, so history and the
 * ruleset drift apart quietly: a rule added months ago may never have been run
 * over the transactions it describes. Nothing on any screen said so.
 *
 * IT MATTERS MOST AT THE MOMENT OF AN EDIT. Every write here re-runs the sweep,
 * so a one-character fix to one pattern would otherwise re-file every drifted
 * row at the same instant and report the lot as its own doing. Knowing the
 * figure beforehand is what lets the message tell those two apart.
 */
export async function ruleDrift(scope: Scope): Promise<number> {
  /* TWO READS IN PARALLEL, BECAUSE NEITHER NEEDS THE OTHER'S ANSWER. On
     Postgres a sequential pair is two round trips for a figure that sits beside
     a button; on SQLite the `Promise.all` costs nothing, because both resolve
     already-computed values. `getProfile` in `src/lib/profile.ts` makes the same
     call for the same reason. */
  /* ONE AFTER ANOTHER, not `Promise.all`: inside a transaction the three reads
     share one Postgres client, and overlapping queries on a client are queued
     by today's driver and refused by the next (`pg` warns that it will be). */
  const rules = await listRules(scope);
  const transactions = await scope.store.transactions.list();
  const guard = await readRuleGuard(scope);

  let n = 0;
  const categorising = rules.filter((r) => r.categoryId);
  for (const t of transactions) {
    if (t.manualCategory) continue;
    // Same rule set the sweep consults, or drift would count rows it never moves.
    const hit = applyRules(t.transferPeerAccountId ? categorising : rules, {
      description: t.description, counterparty: t.counterparty, accountId: t.accountId,
      securityId: t.securityId, movement: t.movement,
    }, guard);
    const next = hit?.marksInternal ? null : (hit?.categoryId ?? null);
    if (next !== t.categoryId || takesRuleFlag(hit, t)) n++;
  }
  return n;
}

/**
 * Re-run every rule over every transaction, and report what moved.
 *
 * ONE COPY, because the merge path needs the identical sweep and had its own:
 * a category merge moves the rules to the destination, and without a re-run the
 * transactions they match keep whatever they had until the next import — a
 * merge that looks half-applied.
 *
 * A HAND-SET CATEGORY IS NEVER TOUCHED. The oldest promise on this screen, and
 * the reason this is safe to run after every single edit.
 *
 * AND A CORROBORATED TRANSFER IS NEVER RE-ARGUED. (This guard lived in a second
 * copy, `lib/recategorise.ts`, which only the transactions screen called; every
 * other caller — the rules Service, the API, category merge, AI accept, the
 * script — ran this one without it. Two sweeps with different answers is how
 * settled transfers got un-settled.) The highest-priority starter rule,
 * `^(buy|kauf|sell|…|trade)\b → mark internal`, also matches "Trade Republic
 * a67c…", the monthly savings-plan transfer, so an unguarded re-run set those
 * rows back to internal and stripped their category, removing the money from
 * the investment bucket again. When `transferPeerAccountId` is set the internal
 * question was answered from evidence on BOTH sides of the pair (amount, dates,
 * destination); a pattern that recognises a word has nothing to add. So for
 * those rows only rules that ASSIGN A CATEGORY are consulted.
 */
export async function reapplyRules(scope: Scope): Promise<number> {
  /* ONE AT A TIME, NOT `Promise.all`. This always runs inside a unit of work, and on
     Postgres that is one client: overlapping queries on it are queued today with a
     deprecation warning and refused by the next major of `pg`, which would roll the
     whole operation back. `ruleDrift` reads in sequence for the same reason. */
  const rules = await listRules(scope);
  const transactions = await scope.store.transactions.list();
  const guard = await readRuleGuard(scope);

  /* DECIDED IN MEMORY, THEN WRITTEN IN ONE CALL, AND THE MATCHING CANNOT MOVE
     INTO SQL AT ALL. A pattern is a JavaScript regular expression, and neither
     SQLite's `LIKE` nor Postgres's `~` is that dialect — pushing the match down
     would mean the same ruleset filed different transactions on the two
     adapters, which is the one failure a port exists to prevent.
     `src/domain/rules.ts` carries the argument.

     ONLY WHAT MOVED GOES DOWN, and `applyCategories` states that the caller is
     answerable for that. Handing over every transaction with its unchanged
     category would be twelve thousand no-op updates on the table the rollup
     reads — and it would make `moved`, the figure this function exists to
     report, impossible to derive from what was written. */
  const categorising = rules.filter((r) => r.categoryId);
  const changes: Array<{ id: number; categoryId: string | null; ruleId: number | null }> = [];
  for (const t of transactions) {
    if (t.manualCategory) continue;
    const hit = applyRules(t.transferPeerAccountId ? categorising : rules, {
      description: t.description, counterparty: t.counterparty, accountId: t.accountId,
      securityId: t.securityId, movement: t.movement,
    }, guard);
    const next = hit?.marksInternal ? null : (hit?.categoryId ?? null);
    const nextRule = hit?.ruleId ?? null;
    if (next !== t.categoryId || nextRule !== t.ruleId) {
      changes.push({ id: t.id, categoryId: next, ruleId: nextRule });
    }
  }

  await scope.store.transactions.applyCategories(changes);
  invalidate();
  return changes.length;
}

/** Create or update one rule. The caller then runs `refile`. */
export async function saveRule(
  scope: Scope, id: number | null, draft: RuleDraft,
): Promise<{ id: number; alreadyAdrift: number }> {
  const check = checkPattern(draft.pattern);
  if (!check.ok) throw new Error(check.reason);

  /* MEASURED BEFORE THE WRITE, so the message can separate what this edit did
     from what the ruleset had been owed since the last time anybody applied it.
     Without it a one-character fix reports every drifted row as its own. */
  const alreadyAdrift = await ruleDrift(scope);

  const values = {
    pattern: draft.pattern.trim(),
    categoryId: draft.marksInternal ? null : draft.categoryId,
    priority: Number.isFinite(draft.priority) ? draft.priority : 100,
    marksInternal: draft.marksInternal,
    matchField: draft.matchField ?? "description",
    accountId: draft.accountId ?? null,
    ...(draft.author !== undefined ? { author: draft.author } : {}),
    ...(draft.confirmed !== undefined ? { confirmed: draft.confirmed } : {}),
  };

  /* `update` REFUSES AN ABSENT OR FOREIGN ROW AND `create` CANNOT HAVE ONE, so
     the "no longer exists" sentence moved into the repository. It throws the
     same words — see `rules.update` in each adapter — because a silent
     no-op on somebody else's rule looks exactly like an edit that did not
     stick, which is `src/lib/scope.ts` § requireOwned's whole argument. */
  const saved = id
    ? await scope.store.rules.update(id, values)
    : await scope.store.rules.create(values);

  return { id: saved.id, alreadyAdrift };
}

export type RuleImpact = {
  pattern: string;
  /** Where it currently files things, or null when it marks internal transfers. */
  category: string | null;
  marksInternal: boolean;
  /** How many transactions this rule is currently the reason for. */
  transactions: number;
};

/** What a delete would release. A read — call it first and show it. */
export async function ruleImpact(scope: Scope, id: number): Promise<RuleImpact> {
  const rule = await scope.store.rules.find(id);
  if (!rule) throw new Error("That rule no longer exists.");

  /* THE CATEGORY LOOKUP IS NOW USER-SCOPED, AND IT WAS NOT. The statement this
     replaces was `where(eq(categories.id, rule.categoryId))` with no `user_id`
     predicate — so a rule pointing at another user's category would have
     resolved that user's category NAME into this dialog. It could not happen
     through the app, because a rule's category comes off a picker built from
     this scope's own list and `rules.category_id` references `categories.id`
     without checking whose either row is; it was one bad row away from being
     reachable. `scope.store.categories.find` cannot express the unscoped form:
     `src/lib/scope.ts` § requireOwned is why every `find` on the port carries
     the user id in its WHERE clause. */
  const [transactions, category] = await Promise.all([
    scope.store.reports.transactionsByRule(id),
    rule.categoryId ? scope.store.categories.find(rule.categoryId) : Promise.resolve(undefined),
  ]);

  return {
    pattern: rule.pattern,
    category: category?.name ?? null,
    marksInternal: rule.marksInternal,
    transactions,
  };
}

/**
 * Remove a rule; the caller's `refile` releases what it was filing.
 *
 * The transactions are NOT left as they were. A row filed by a rule that no
 * longer exists is a row nobody can explain — and the next re-run would release
 * it anyway, so leaving it would only mean the screen disagreed with itself
 * until something else triggered a sweep.
 */
export async function deleteRule(
  scope: Scope, id: number,
): Promise<{ alreadyAdrift: number }> {
  const alreadyAdrift = await ruleDrift(scope);
  await scope.store.rules.remove(id);
  return { alreadyAdrift };
}
