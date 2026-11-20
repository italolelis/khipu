#!/usr/bin/env tsx
/**
 * Bring the Auth0 tenant to what Khipu declares. khipu-private#305, ADR-0014.
 *
 *   npm run auth0:tenant                # dry run (the default): print the diff, change nothing
 *   npm run auth0:tenant -- --dry-run   # the same, spelled out
 *   npm run auth0:tenant -- --apply     # send the plan
 *
 * THE DEFAULT IS THE SAFE ONE. Applying needs a flag you typed, because the thing
 * on the other end is the front door of an app holding someone's bank access. A
 * bare `npm run` reads the tenant and prints; it never writes.
 *
 * WHAT IT OWNS is `src/lib/auth/tenant/desired.ts`, and nothing else: the
 * passwordless email connection, app grants, bot and breached-password detection,
 * the MFA policy and its Action, the Universal Login theme and text, the tenant's
 * name. It refuses to touch anything outside that (see ./plan.ts). Idempotent:
 * run it twice and the second plan is empty.
 *
 * CREDENTIALS: AUTH0_MGMT_TOKEN (short-lived, yours), else the existing M2M
 * client. It never creates an application. See docs/self-hosting/deploy.md § Auth0 tenant.
 *
 * Every driving adapter here goes through a Service; this one touches no storage
 * and no Khipu data, only the identity provider's configuration, so it imports
 * the tenant module and nothing from `@/db` or `@/storage`.
 */
import { readFileSync } from "node:fs";
import { config } from "dotenv";
import { applyPlan, createManagement, readTenant, resolveToken, type FetchLike } from "@/lib/auth/tenant/api";
import { desiredTenant, readThemeTokens } from "@/lib/auth/tenant/desired";
import { describePlan, planNotes, planTenant } from "@/lib/auth/tenant/plan";

config({ path: ".env.local", quiet: true });

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
if (apply && args.has("--dry-run")) {
  console.error("--apply and --dry-run contradict each other; pick one.");
  process.exit(2);
}

const domain = process.env.AUTH0_DOMAIN;
if (!domain) {
  console.error("Set AUTH0_DOMAIN (for example your-tenant.eu.auth0.com).");
  process.exit(2);
}

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const desired = desiredTenant(process.env, readThemeTokens(css));

const fetchFn = fetch as unknown as FetchLike;
const token = await resolveToken(process.env, fetchFn);
const api = createManagement(domain, token, fetchFn, { gapMs: 250 });

const current = await readTenant(api, desired);
const plan = planTenant(current, desired);

const notes = planNotes(current, desired);
for (const n of notes) console.log(`\nNote: ${n}`);

if (plan.length === 0) {
  console.log(`✓ ${domain} already matches. Nothing to change.`);
  process.exit(0);
}

console.log(`\n${apply ? "Applying" : "Dry run:"} ${plan.length} change(s) to ${domain}\n`);
for (const line of describePlan(plan)) console.log(`  ${line}`);

if (!apply) {
  console.log("\n  Nothing was changed. Re-run with --apply to send this plan.\n");
  process.exit(0);
}

console.log("");
const results = await applyPlan(api, plan);
const lines = describePlan(results.map((r) => r.change));
let failed = false;
results.forEach((r, i) => {
  const o = r.outcome;
  const mark = o.status === "applied" ? "✓" : o.status === "failed" ? "✗" : "-";
  const note =
    o.status === "needs-paid-plan" ? "  needs a paid plan on this tenant; not retried"
    : o.status === "skipped" || o.status === "failed" ? `  ${o.why}`
    : "";
  if (o.status === "failed") failed = true;
  console.log(`  ${mark} ${lines[i]}${note}`);
});
console.log("");
process.exit(failed ? 1 : 0);
