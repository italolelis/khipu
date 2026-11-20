#!/usr/bin/env tsx
/**
 * Manage categorisation rules and re-apply them over history.
 *
 *   npm run rules                                  # list
 *   npm run rules -- seed                          # install the starter set
 *   npm run rules -- add "/rewe/i" "Groceries & drugstore" variable
 *   npm run rules -- apply                         # re-run over all transactions
 */
import { scriptScope, systemCtx } from "./_scope";
import {
  addRuleByCategoryName, listRuleCategories, listRules, reapplyRules, seedStarterRules,
} from "@/services/rules";

const { scope, rest: argv } = await scriptScope();
const ctx = systemCtx(scope);
const [cmd, ...rest] = argv;

if (cmd === "seed") {
  const r = await seedStarterRules(ctx);
  console.log(`✓ ${r.added} rules added (${r.alreadyPresent} already present)`);
} else if (cmd === "add") {
  const [pattern, category, bucket = "variable"] = rest;
  if (!pattern || !category) {
    console.error('usage: npm run rules -- add "<pattern>" "<Category>" [fixed|invest|variable]');
    process.exit(1);
  }
  await addRuleByCategoryName(ctx, { pattern, category, bucket });
  console.log(`✓ ${pattern} → ${category} (${bucket})`);
} else if (cmd === "apply") {
  /* The Operation is the sweep this branch used to hand-roll: a hand-set
     category is never touched, and every change lands in one unit of work. */
  const rules = await listRules(ctx);
  const { recategorised } = await reapplyRules(ctx);
  console.log(`✓ re-applied ${rules.length} rules over history — ${recategorised} changed, manual categories left alone`);
} else {
  const rules = await listRules(ctx);
  const cats = new Map((await listRuleCategories(ctx)).map((c) => [c.id, c]));
  if (!rules.length) { console.log("no rules yet — run: npm run rules -- seed"); process.exit(0); }
  console.log(`\n  ${rules.length} rules\n`);
  for (const r of rules) {
    const c = r.categoryId ? cats.get(r.categoryId) : null;
    console.log(`  ${String(r.priority).padStart(4)}  ${r.pattern.padEnd(46).slice(0, 46)} → ${r.marksInternal ? "[internal]" : `${c?.name ?? "?"} (${c?.bucket ?? "?"})`}`);
  }
  console.log();
}
