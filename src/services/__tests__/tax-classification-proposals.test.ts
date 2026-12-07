import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   PROPOSING TAX CLASSIFICATIONS THROUGH THEIR SERVICE (#43, ADR-0031). THE MODEL
   IS NEVER CALLED: the client module is replaced before anything imports it, and
   `answer` decides what the stub "read" for each batch it is handed, so a test
   chooses which ISINs come back with a document, which are left out, and which
   batch fails outright.

   WHY BATCHES. The first version asked every unclassified security in one call
   with a 2,500-token budget. A reasoning model spent all of it thinking about
   thirty-odd funds, answered nothing, and the job failed with no proposal; the
   screen never said so. These tests pin the shape that replaced it: a few
   securities per call, progress on the job, a failed batch that costs only its
   own securities, and a message that says what happened.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

type Answer = { isin: string; value: string; citation: string; basis: string };
let asked: string[][] = [];
let budgets: number[] = [];
let phases: Array<{ phase: string | null; done: number; total: number | null }> = [];
let watching: Awaited<ReturnType<typeof reader>> | null = null;
/** What the stub answers for one batch of ISINs; throw to fail the batch. */
let answer: (isins: string[]) => Answer[] = (isins) => isins.map(cited);

const cited = (isin: string): Answer =>
  ({ isin, value: "EQUITY_FUND", citation: `https://example.invalid/${isin}.pdf`, basis: "The factsheet says equity fund." });

const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { user: string; maxTokens?: number }) => {
      const isins = [...o.user.matchAll(/^- (\S+) \(/gm)].map((m) => m[1]!);
      asked.push(isins);
      budgets.push(o.maxTokens ?? 0);
      if (watching) {
        const { listJobs } = await import("@/services/jobs");
        const j = (await listJobs(watching, { limit: 1 }))[0]!;
        phases.push({ phase: j.phase, done: j.done, total: j.total });
      }
      return {
        model: "stub/model", promptTokens: 10, completionTokens: 5, costUsd: 0.001, generationId: null,
        data: { classifications: answer(isins) },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { saveProfile } = await import("@/lib/profile");
const { saveCredentials } = await import("@/lib/sources/credentials");
const { ingest } = await import("@/lib/sources/importer");
const { aiSpend } = await import("@/lib/ai/config");
const { sessionContext } = await import("@/services/operation");
const { setTaxResidence } = await import("@/services/tax");
const { getTaxClassifications, proposeTaxClassifications } = await import("@/services/tax-classification");
const { getJob } = await import("@/services/jobs");

const YEAR = 2025;

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tcp-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "DE" });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: YEAR, country: "DE", changedResidence: false });
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  return ctx;
}
type Ctx = Awaited<ReturnType<typeof reader>>;

/** A fresh, well-formed ISIN, so no two tests share a Security in the shared store. */
const isin = () => `IE${randomUUID().replace(/-/g, "").slice(0, 9).toUpperCase()}7`;

/** `n` funds bought at one broker, named so their order on screen (and so in the batches) is known. */
async function holdingFunds(ctx: Ctx, n: number): Promise<string[]> {
  const isins = Array.from({ length: n }, isin);
  const name = (i: number) => `Fund ${String(i + 1).padStart(2, "0")}`;
  await ingest(ctx.scope, "degiro", {
    accounts: [{ externalId: "a", name: "Broker", kind: "brokerage", currency: "EUR" }],
    transactions: isins.map((s, i) => ({
      externalId: `t${i}`, accountExternalId: "a", date: "2024-01-03", amount: -100, currency: "EUR",
      description: `BUY ${s}`, securityIsin: s, quantity: 1, pricePerShare: 100, movement: "trade" as const,
    })),
    holdings: isins.map((s, i) => ({ accountExternalId: "a", name: name(i), isin: s, value: 100, shares: 1, assetClass: "equity-etf" })),
    warnings: [],
  });
  for (const [i, s] of isins.entries()) {
    await ctx.scope.shared.securities.upsert({ id: s, isin: s, name: name(i), assetClass: "equity-etf" });
  }
  return isins;
}

async function finished(ctx: Ctx, id: string) {
  for (let i = 0; i < 400; i++) {
    const j = await getJob(ctx, { id });
    if (j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("never finished");
}

const reset = (a: typeof answer = (isins) => isins.map(cited)) => {
  asked = []; budgets = []; phases = []; watching = null; answer = a;
};

/** Which of `isins` now carry a model's waiting proposal. */
async function proposedOf(ctx: Ctx, isins: string[]): Promise<string[]> {
  const rows = (await getTaxClassifications(ctx, { year: YEAR })).securities;
  return isins.filter((s) => rows.find((r) => r.isin === s)?.proposal?.from === "MODEL");
}

test("SECURITIES ARE ASKED IN BATCHES OF EIGHT, each ISIN once, each call with room to answer", async () => {
  reset();
  const ctx = await reader();
  const isins = await holdingFunds(ctx, 10);
  watching = ctx;
  const job = await finished(ctx, (await proposeTaxClassifications(ctx, { year: YEAR })).id);
  assert.equal(job.status, "done", job.message ?? "");
  assert.deepEqual(asked.map((b) => b.length), [8, 2]);
  assert.deepEqual(asked.flat().sort(), [...isins].sort());
  assert.ok(budgets.every((b) => b >= 8000), `each batch has a budget a reasoning model can answer in: ${budgets}`);
  assert.deepEqual(phases, [
    { phase: "Researching batch 1 of 2", done: 0, total: 2 },
    { phase: "Researching batch 2 of 2", done: 1, total: 2 },
  ]);
  assert.equal((await aiSpend(ctx.scope)).calls, 2, "every call is recorded");
});

test("THE MESSAGE COUNTS THE PROPOSALS, and the securities left for the reader", async () => {
  const ctx = await reader();
  const isins = await holdingFunds(ctx, 5);
  const uncited = new Set(isins.slice(0, 2));
  reset((batch) => batch.filter((s) => !uncited.has(s)).map(cited));
  const job = await finished(ctx, (await proposeTaxClassifications(ctx, { year: YEAR })).id);
  assert.equal(job.status, "done", job.message ?? "");
  assert.equal(job.message,
    "3 proposed. Review them below and save. 2 had no document the model could cite, so they are yours to choose.");
  assert.deepEqual(await proposedOf(ctx, isins), isins.slice(2));
});

test("A FAILED BATCH LOSES ONLY ITS OWN SECURITIES, and the message says to ask again", async () => {
  const ctx = await reader();
  const isins = await holdingFunds(ctx, 10);
  reset((batch) => {
    if (batch.includes(isins[0]!)) throw new Error("Response hit the 8000-token limit.");
    return batch.map(cited);
  });
  const job = await finished(ctx, (await proposeTaxClassifications(ctx, { year: YEAR })).id);
  assert.equal(job.status, "done", job.message ?? "");
  assert.deepEqual(await proposedOf(ctx, isins), isins.slice(8), "the second batch's proposals are kept");
  assert.equal(job.message,
    "2 proposed. Review them below and save. 8 were not answered (Response hit the 8000-token limit.); ask again for those.");
  assert.equal((await aiSpend(ctx.scope)).calls, 1, "a call that answered nothing costs nothing on the record");
});

test("EVERY BATCH FAILING FAILS THE JOB, with the model's own reason", async () => {
  const ctx = await reader();
  const isins = await holdingFunds(ctx, 10);
  reset(() => { throw new Error("Response hit the 8000-token limit, of which 8000 went on internal reasoning."); });
  const job = await finished(ctx, (await proposeTaxClassifications(ctx, { year: YEAR })).id);
  assert.equal(job.status, "failed");
  assert.equal(job.message, "Response hit the 8000-token limit, of which 8000 went on internal reasoning.");
  assert.deepEqual(await proposedOf(ctx, isins), []);
});
