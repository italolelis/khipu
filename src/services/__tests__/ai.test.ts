import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   KHIPU'S OWN AI THROUGH ITS SERVICE (khipu-private#250): the key and the model settings,
   which is what is left after #178 removed the categorisation suggestions. OPENROUTER
   IS NEVER CALLED: the client module is replaced before anything imports it. The
   encryption key is injected so the credential store never creates a keyfile under
   data/.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

/* How many port transactions the observed store has open; `checkKey` records it. */
let openTransactions = () => 0;
const keyChecks: number[] = [];
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    listModels: async () => [{ id: "stub/a", name: "A", promptPrice: 0, contextLength: 1 }],
    checkKey: async (key: string) => {
      keyChecks.push(openTransactions());
      /* The one key OpenRouter refuses, so a replacement can be turned down. */
      if (key === "sk-refused") throw new Error("OpenRouter rejected the key (401).");
      return { label: "stub key", usage: 1.5, limit: null };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext, PermissionDenied, OperationRefused } = await import("@/services/operation");
const ai = await import("@/services/ai");
const { saveCredentials } = await import("@/lib/sources/credentials");

async function fresh(opts: { key?: boolean } = {}) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ai-${scope.userId}@example.invalid` });
  if (opts.key !== false) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  return { scope, ctx: sessionContext(scope) };
}

test("SAVING THE OPENROUTER KEY REFUSES EVERY TOKEN, AND MODELS ARE ORDINARY OPERATIONS", async () => {
  const { scope, ctx } = await fresh({ key: false });
  const everything = { scope, actor: { kind: "PAT" as const, id: "t", permissions: ["khipu.ai.write", "khipu.ai.read", "khipu.read"] as const } };
  await assert.rejects(ai.connectOpenRouter(everything, { apiKey: "sk-x" }), PermissionDenied);
  assert.equal(ai.connectOpenRouter.sessionOnly, true);

  const done = await ai.connectOpenRouter(ctx, { apiKey: " sk-x " });
  assert.equal(done.label, "stub key");
  assert.deepEqual((await ai.availableModels(everything, undefined)).map((m) => m.id), ["stub/a"]);

  const saved = await ai.saveAiModels(everything, { categoriseModels: [" a/b ", ""], adviseModels: ["c/d"] });
  assert.deepEqual(saved, { categoriseModels: ["a/b"], adviseModels: ["c/d"] });
  assert.deepEqual(await ai.getAiModels(everything, undefined), saved);
  await ai.saveAiModels(everything, { categoriseModels: ["z"], adviseModels: ["z"] }, { dryRun: true });
  assert.deepEqual(await ai.getAiModels(everything, undefined), saved, "a dry run stores nothing");
});

test("THE KEY IS CHECKED OVER THE NETWORK BEFORE ANY TRANSACTION OPENS, NOT INSIDE ONE", async () => {
  const { scope } = await fresh({ key: false });
  let open = 0, entered = 0;
  const store = new Proxy(scope.store, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop !== "transaction") return v;
      return async (fn: never) => {
        open++; entered++;
        try { return await (v as (f: never) => Promise<unknown>).call(target, fn); } finally { open--; }
      };
    },
  });
  openTransactions = () => open;
  keyChecks.length = 0;
  try {
    const out = await ai.connectOpenRouter(sessionContext({ ...scope, store }), { apiKey: "sk-y" });
    assert.equal(out.label, "stub key");
  } finally { openTransactions = () => 0; }
  assert.deepEqual(keyChecks, [0], "the HTTP key check ran while a port transaction was open");
  assert.ok(entered > 0, "the key was stored through a transaction, so the observer saw the write");
  assert.equal((await ai.availableModels(sessionContext(scope), undefined)).length, 1, "the key was stored");
});

test("A NEW KEY REPLACES THE OLD ONE, AND A REFUSED ONE LEAVES IT IN PLACE", async () => {
  /* The settings card offers "Replace key" on a connected card and sends the
     new key through this same Operation. What it promises the reader is that a
     mistyped replacement costs them nothing: the old key stays stored and the
     card stays connected, because the check runs before anything is written. */
  const { scope, ctx } = await fresh({ key: false });
  const { getCredentials, listConnections } = await import("@/lib/sources/credentials");
  const status = async () => (await listConnections(scope)).find((c) => c.sourceId === "openrouter")?.status;

  await ai.connectOpenRouter(ctx, { apiKey: "sk-first" });
  await ai.connectOpenRouter(ctx, { apiKey: "sk-second" });
  assert.equal((await getCredentials(scope, "openrouter"))?.apiKey, "sk-second");
  assert.equal(await status(), "connected");

  await assert.rejects(ai.connectOpenRouter(ctx, { apiKey: "sk-refused" }), OperationRefused);
  assert.equal((await getCredentials(scope, "openrouter"))?.apiKey, "sk-second", "a refused key overwrote the working one");
  assert.equal(await status(), "connected", "a refused key disconnected the card");
});

test("ANOTHER USER'S KEY IS NOT YOURS: NO KEY MEANS NO MODEL LIST", async () => {
  const a = await fresh();
  const b = await fresh({ key: false });
  assert.equal((await ai.availableModels(a.ctx, undefined)).length, 1);
  assert.deepEqual(await ai.availableModels(b.ctx, undefined), []);
});
