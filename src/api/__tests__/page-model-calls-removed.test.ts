import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   THE IN-PAGE MODEL CALLS ARE GONE FROM THE WIRE (#179, spec #170). Khipu calls
   no model, so the endpoints that asked one for a budget plan, a property's
   value, a company's financing news or a provider's cancellation terms, and the
   two that previewed what such a call would send, are not in the spec and not
   routed. A client still calling one must fail clearly: the API's standard
   not-found problem, never a 2xx and never a 405 that implies the path exists.

   THE TOKEN HOLDS EVERY PERMISSION THOSE ENDPOINTS ONCE NEEDED that still exists
   (`khipu.ai.write` was retired by #180), so a 404 here is
   the route being absent, not a 403 dressed up. `callApi` also checks that an
   unmatched request answers `application/problem+json` under the spec's base.
--------------------------------------------------------------------------- */

const EVERYTHING: Permission[] = [
  "khipu.read", "khipu.budgets.read", "khipu.budgets.write",
  "khipu.transactions.read", "khipu.categories.read", "khipu.property.read", "khipu.property.write",
  "khipu.equity.read", "khipu.equity.write", "khipu.subscriptions.read", "khipu.subscriptions.write",
  "khipu.jobs.read",
];

const REMOVED: Array<[method: string, path: string]> = [
  ["POST", "/api/budget-plan-suggestions"],
  ["POST", "/api/properties/1/valuation-researches"],
  ["PUT", "/api/employers/1/news-watch"],
  ["POST", "/api/employers/1/news-checks"],
  ["POST", "/api/subscription-term-lookups"],
  ["GET", "/api/ai-snapshot"],
  ["GET", "/api/ai-portfolio-snapshot"],
];

test("EVERY REMOVED MODEL-CALLING ENDPOINT ANSWERS THE NOT-FOUND PROBLEM", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `m-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions: EVERYTHING });
  const headers = { authorization: `Bearer ${t.secret}` };
  for (const [method, path] of REMOVED) {
    const r = await callApi(method, path, { headers, ...(method === "GET" ? {} : { json: {} }) });
    assert.equal(r.status, 404, `${method} ${path} should be gone, answered ${r.status}`);
  }
});
