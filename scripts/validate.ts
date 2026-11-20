#!/usr/bin/env tsx
/** Validate any JSON against the dashboard schema.  npm run validate -- <file> */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { financeSchema } from "../src/lib/schema";

const file = resolve(process.argv[2] ?? "data/finances.json");
if (!existsSync(file)) {
  console.error(`✗ not found: ${file}`);
  process.exit(1);
}

let raw: unknown;
try {
  raw = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`✗ not valid JSON: ${(e as Error).message}`);
  process.exit(1);
}

const r = financeSchema.safeParse(raw);
if (!r.success) {
  console.error(`\n✗ ${file} — ${r.error.issues.length} issue(s):\n`);
  for (const i of r.error.issues.slice(0, 25)) {
    console.error(`  ${i.path.join(".") || "(root)"} — ${i.message}`);
  }
  process.exit(1);
}

const d = r.data;
console.log(`\n✓ ${file}\n`);
console.log(`  periods    ${d.periods.length}`);
for (const p of d.periods) {
  const b = { fixed: 0, invest: 0, variable: 0 };
  for (const l of p.lines) b[l.bucket] += l.amount;
  const spend = b.fixed + b.invest + b.variable;
  console.log(
    `    ${(p.shortLabel ?? p.label).padEnd(10)} ${String(p.lines.length).padStart(2)} lines` +
    ` · spend ${Math.round(spend).toLocaleString().padStart(7)}` +
    ` · surplus ${Math.round(p.netIncome - spend).toLocaleString().padStart(7)}` +
    ` · saving ${((b.invest / p.netIncome) * 100).toFixed(1)}%` +
    (p.coverage === "partial" ? "  [PARTIAL]" : "") + (p.derived ? "  [derived]" : ""),
  );
}
const t = (n: number) => `€${Math.round(n).toLocaleString()}`;
console.log(`  accounts   ${d.accounts.length}  ${t(d.accounts.reduce((s, a) => s + a.balance, 0))}`);
console.log(`  holdings   ${d.holdings.length}  ${t(d.holdings.reduce((s, h) => s + h.value, 0))}`);
console.log(`  property   ${d.properties.length}  ${t(d.properties.reduce((s, p2) => s + p2.atCost, 0))}`);
console.log(`  pensions   ${d.pensions.length}  ${t(d.pensions.reduce((s, x) => s + x.currentValue, 0))}`);
console.log(`  loans      ${d.loans.length}  ${t(d.loans.reduce((s, l) => s + l.outstanding, 0))} outstanding`);
console.log(`  goals      ${d.goals.length}\n`);
