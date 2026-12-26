import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/* ---------------------------------------------------------------------------
   "AI ANALYSIS" OFF MEANS NOTHING LEAVES THIS MACHINE (Settings says so). Only
   advice, goal suggestions and the post-sync sort read the switch; every other
   model flow checked for a stored key and went ahead, so an agent token or a click
   on an assist button sent merchant text and the profile brief to the provider
   with the switch off (X-53eece6c6d).

   The model client is replaced by a counter, so "nothing was sent" is a number.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

let modelCalls = 0;
const real = await import("@/lib/ai/client");
const counted = <T>(out: T) => async () => { modelCalls++; return out; };
mock.module("@/lib/ai/client", {
  namedExports: { ...real, chatJson: counted(undefined), chatText: counted(undefined), chat: counted(undefined) },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext, systemContext, OperationRefused } = await import("@/services/operation");
const ai = await import("@/services/ai");
const { saveCredentials } = await import("@/lib/sources/credentials");
const { saveProfile } = await import("@/lib/profile");

async function fresh(aiEnabled: boolean) {
  modelCalls = 0;
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `sw-${scope.userId}@example.invalid` });
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  await saveProfile(scope, { preferences: { aiEnabled } });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP 1", externalId: "t0",
  });
  return scope;
}

const SWITCHED_OFF = /switched off/i;

test("WITH THE SWITCH OFF, THE KEY HELPER REFUSES SO NO FLOW CAN REACH THE MODEL", async () => {
  const scope = await fresh(false);
  await assert.rejects(ai.apiKeyOf(scope), (e) => e instanceof OperationRefused && SWITCHED_OFF.test(e.message));
});

test("WITH THE SWITCH OFF, THE SORT AND THE RULE SUGGESTIONS SEND NOTHING", async () => {
  const scope = await fresh(false);
  await assert.rejects(ai.sortUncategorised(systemContext(scope), undefined), SWITCHED_OFF);
  await assert.rejects(ai.requestRuleSuggestions(sessionContext(scope), undefined), SWITCHED_OFF);
  assert.equal(modelCalls, 0);
});

test("WITH THE SWITCH ON THE KEY IS RETURNED AS BEFORE", async () => {
  const scope = await fresh(true);
  assert.equal(await ai.apiKeyOf(scope), "sk-test");
});

/* THE WALK: every file that reads the OpenRouter credential is either the one place
   that checks the switch for it, or checks it itself. A flow added tomorrow that
   reads the key with neither fails here rather than in a privacy report. */
test("EVERY READER OF THE MODEL KEY ALSO READS THE SWITCH", () => {
  const readers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "__tests__") walk(path); continue; }
      if (!/\.tsx?$/.test(entry.name)) continue;
      const src = readFileSync(path, "utf8");
      if (/getCredentials\(\s*\w+\s*,\s*(AI|AI_PROVIDER|"openrouter")\s*\)/.test(src)) readers.push(path);
    }
  };
  walk(join(process.cwd(), "src"));
  /* FEWER EVERY TIME A MODEL CALL IS REMOVED (#170): property research and financing
     news went in #179. Zero is a stale pattern until the last reader goes with #180. */
  assert.ok(readers.length >= 1, `the walk found ${readers.length} readers; its pattern has gone stale`);
  for (const file of readers) {
    assert.match(readFileSync(file, "utf8"), /assertAiEnabled|aiEnabled/, `${file} reads the model key without the switch`);
  }
});
