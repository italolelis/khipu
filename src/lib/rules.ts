import { invalidate } from "@/lib/cache";
import type { Verdict } from "@/lib/category-tree";
import type { Scope } from "@/lib/scope";
import { isBrokerEvent } from "@/lib/text-match";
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

export function ruleMatches(rule: StoredRule, tx: Matchable): boolean {
  if (rule.accountId && rule.accountId !== tx.accountId) return false;
  const p = rule.pattern;
  const fields = haystacks(rule, tx).filter(Boolean);

  if (p.startsWith("/") && p.lastIndexOf("/") > 0) {
    const end = p.lastIndexOf("/");
    let re: RegExp;
    try {
      re = new RegExp(p.slice(1, end), p.slice(end + 1) || "i");
    } catch {
      return false; // a malformed pattern must not break the whole import
    }
    return fields.some((h) => re.test(h));
  }
  const needle = p.toLowerCase();
  return fields.some((h) => h.toLowerCase().includes(needle));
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

   EVERY WRITE HERE RE-RUNS THE RULESET, because a rule is retroactive by
   definition: it applies to every transaction already imported, not just the
   next one. Saving without re-running is the CLI's two-step, and the second
   step is the one people forget — leaving a screen that shows a rule which
   appears to do nothing.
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

  if (p.startsWith("/") && p.lastIndexOf("/") > 0) {
    const end = p.lastIndexOf("/");
    try {
      new RegExp(p.slice(1, end), p.slice(end + 1) || "i");
    } catch (e) {
      return {
        ok: false,
        reason: `That is not a valid regular expression: ${e instanceof Error ? e.message : "it could not be parsed"}.`,
      };
    }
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
 * What the sweep makes of one row. One function, so `ruleDrift` counts exactly
 * what `reapplyRules` moves. Callers skip hand-categorised rows.
 */
function sweepRow(
  t: Transaction, rules: readonly StoredRule[], categorising: readonly StoredRule[], guard: RuleGuard,
) {
  const paired = !!t.transferPeerAccountId;
  const hit = applyRules(paired ? categorising : rules, {
    description: t.description, counterparty: t.counterparty, accountId: t.accountId,
    securityId: t.securityId, movement: t.movement,
  }, guard);
  const marks = hit?.marksInternal ?? false;
  const categoryId = marks ? null : (hit?.categoryId ?? null);

  /* THE FLAG FOLLOWS THE RULE IN BOTH DIRECTIONS (ADR-0008). Only the importer
     used to set it, so a new marking rule counted rows as re-filed that stayed
     in income until their account was imported again.

     A `manual` or `adapter` flag has another author and is left alone. An
     `own_name` flag is only netting's guess, which a Rule outranks. A paired row
     was never asked about marking rules, so its `rule` flag is not withdrawn. */
  let flag: { isInternal: boolean; internalReason?: "rule" } | null = null;
  if (marks && (t.internalReason === "own_name" || (!t.isInternal && t.internalReason === null))) {
    flag = { isInternal: true, internalReason: "rule" };
  } else if (!marks && !paired && t.internalReason === "rule") {
    flag = { isInternal: false };
  }

  return {
    categoryId, ruleId: hit?.ruleId ?? null, flag,
    /* A new `ruleId` or reason alone changes nothing the reader can see. */
    moved: categoryId !== t.categoryId || (!!flag && flag.isInternal !== t.isInternal),
  };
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
    if (!t.manualCategory && sweepRow(t, rules, categorising, guard).moved) n++;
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

     ONLY WHAT CHANGED GOES DOWN, and `applyCategories` states that the caller is
     answerable for that. Handing over every transaction with its unchanged
     category would be twelve thousand no-op updates on the table the rollup
     reads. */
  const categorising = rules.filter((r) => r.categoryId);
  const changes: Array<{ id: number; categoryId: string | null; ruleId: number | null }> = [];
  const flags: Array<[number, { isInternal: boolean; internalReason?: "rule" }]> = [];
  let moved = 0;
  for (const t of transactions) {
    if (t.manualCategory) continue;
    const next = sweepRow(t, rules, categorising, guard);
    if (next.categoryId !== t.categoryId || next.ruleId !== t.ruleId) {
      changes.push({ id: t.id, categoryId: next.categoryId, ruleId: next.ruleId });
    }
    if (next.flag) flags.push([t.id, next.flag]);
    if (next.moved) moved++;
  }

  await scope.store.transactions.applyCategories(changes);
  for (const [id, flag] of flags) await scope.store.transactions.reclassify(id, flag);
  invalidate();
  return moved;
}

/** Create or update one rule, then re-file the history it now covers. */
export async function saveRule(
  scope: Scope, id: number | null, draft: RuleDraft,
): Promise<{ id: number; recategorised: number; alreadyAdrift: number }> {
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

  return { id: saved.id, recategorised: await reapplyRules(scope), alreadyAdrift };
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
 * Remove a rule and release what it was filing.
 *
 * The transactions are NOT left as they were. A row filed by a rule that no
 * longer exists is a row nobody can explain — and the next re-run would release
 * it anyway, so leaving it would only mean the screen disagreed with itself
 * until something else triggered a sweep.
 */
export async function deleteRule(
  scope: Scope, id: number,
): Promise<{ recategorised: number; alreadyAdrift: number }> {
  const alreadyAdrift = await ruleDrift(scope);
  await scope.store.rules.remove(id);
  return { recategorised: await reapplyRules(scope), alreadyAdrift };
}
