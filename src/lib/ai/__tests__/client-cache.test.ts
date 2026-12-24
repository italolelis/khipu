import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { chatJson } from "../client";
import { definePromptTemplate, startPromptRun } from "../prompt-template";

/* ---------------------------------------------------------------------------
   What the client puts on the wire for a cached run, and what it reads back.
   `fetch` is mocked: no key, no network. Only the documented usage fields are
   read; `cache_discount` is deliberately absent from every response below, and
   one response carries it with a value no figure may pick up.
--------------------------------------------------------------------------- */

type Sent = {
  session_id?: string;
  messages: Array<{ role: string; content: unknown }>;
};

function respond(usage: Record<string, unknown> = { prompt_tokens: 1, completion_tokens: 1, cost: 0 }): Sent[] {
  const sent: Sent[] = [];
  mock.method(globalThis, "fetch", async (_u: string | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({
      id: "gen-1", model: "test/model",
      choices: [{ finish_reason: "stop", message: { content: "{}" } }],
      usage,
    }), { status: 200 });
  });
  return sent;
}

afterEach(() => mock.restoreAll());

const base = { apiKey: "k", models: ["test/model"], schema: { name: "s", schema: {} } };

test("a plain call is byte for byte what it was: string messages, no session, no marker", async () => {
  const sent = respond();
  await chatJson({ ...base, system: "rules", user: "batch" });
  assert.deepEqual(sent[0]!.messages, [
    { role: "system", content: "rules" },
    { role: "user", content: "batch" },
  ]);
  assert.equal("session_id" in sent[0]!, false);
});

test("a run's calls carry one session id, and the marker ends the prefix", async () => {
  const sent = respond();
  const t = definePromptTemplate({ name: "t", prefix: ["rules for {{c}}"], tail: "batch {{b}}" });
  const run = startPromptRun(t, { c: "DE" }, "run-1");
  await chatJson({ ...base, ...run.batch({ b: "1" }) });
  await chatJson({ ...base, ...run.batch({ b: "2" }) });
  assert.equal(sent[0]!.session_id, "run-1");
  assert.equal(sent[1]!.session_id, "run-1");
  for (const [i, tail] of ["batch 1", "batch 2"].entries()) {
    assert.deepEqual(sent[i]!.messages, [
      { role: "system", content: [{ type: "text", text: "rules for DE", cache_control: { type: "ephemeral" } }] },
      { role: "user", content: tail },
    ]);
  }
});

test("cached and cache-write tokens are read from prompt_tokens_details, and nothing else", async () => {
  respond({
    prompt_tokens: 2000, completion_tokens: 50, cost: 0.01,
    prompt_tokens_details: { cached_tokens: 1536, cache_write_tokens: 400 },
    cache_discount: 0.99,
  });
  const r = await chatJson({ ...base, system: "s", user: "u" });
  assert.equal(r.cachedTokens, 1536);
  assert.equal(r.cacheWriteTokens, 400);
  assert.equal(r.costUsd, 0.01, "the cost is `usage.cost`, never adjusted by a discount field");
});

test("a response with no details counts zero cached, not NaN", async () => {
  respond();
  const r = await chatJson({ ...base, system: "s", user: "u" });
  assert.equal(r.cachedTokens, 0);
  assert.equal(r.cacheWriteTokens, 0);
});
