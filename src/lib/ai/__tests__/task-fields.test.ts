import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { assignCategories, patternFrom, proposeRules } from "../tasks";
import { validateProposal } from "../validate";

/* ---------------------------------------------------------------------------
   The two free-text fields that were not free in practice.

   Every model in a benchmark over real merchants returned valid JSON, and
   whole families still scored zero, because two fields were plain strings the
   CALLER then had to read back exactly:

     merchant   a model answered "bunq (332×)", echoing the count from the
                prompt; the exact lookup found nothing and dropped every answer
     pattern    models wrote `(?i)REWE` or a bare `A|B`; the first does not
                compile in JavaScript and the second is read as a literal
                substring, so both "match nothing" and are blocked

   The fix is in the schema — an enum of the batch's merchants, and a pattern
   split into kind and body — so these tests assert the REQUEST carries that
   shape, and that what comes back is turned into something the real reader
   matches. The reader is `validateProposal`, which applies the same
   `/body/flags`-or-substring convention as `rules.ts`.

   `fetch` is mocked: no key, no network, no model.
--------------------------------------------------------------------------- */

type Sent = { response_format: { json_schema: { schema: any } } };

function respondWith(content: unknown): Sent[] {
  const sent: Sent[] = [];
  mock.method(globalThis, "fetch", async (_input: string | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({
      id: "gen-test", model: "test/model",
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0 },
    }), { status: 200 });
  });
  return sent;
}

afterEach(() => mock.restoreAll());

const CORPUS = ["REWE Markt GmbH-Zw 4711", "Muster Apotheke Musterstadt", "AMZN.COM/BILL WA", "/dev/null Records"];
/** Does the real reader find it in the corpus? A `warn` (too broad, say) still matched. */
const matches = (pattern: string) => {
  const v = validateProposal({ pattern, category: "x", bucket: "variable", confidence: "high", reasoning: "", matches: [] }, CORPUS);
  return v.ok || v.severity === "warn";
};

test("a regex body becomes /body/i, and every shape models actually sent still matches", () => {
  const cases: Array<[string, string]> = [
    ["REWE", "/REWE/i"],
    ["(?i)REWE", "/REWE/i"],               // OpenAI, DeepSeek: not JavaScript
    ["/REWE/i", "/REWE/i"],                // told not to wrap, wrapped anyway
    ["APOTHEKE|Apotheke", "/APOTHEKE|Apotheke/i"], // bare: was read as a substring
    ["AMZN\\.COM/BILL", "/AMZN\\.COM/BILL/i"],     // a slash inside the body survives
  ];
  for (const [value, want] of cases) {
    const got = patternFrom("regex", value);
    assert.equal(got, want, `regex ${value}`);
    assert.ok(matches(got), `${got} should match the corpus`);
  }
});

test("a substring stays a substring — unless a leading slash would make it a regex", () => {
  assert.equal(patternFrom("contains", "  rewe markt "), "rewe markt");
  assert.ok(matches("rewe markt"));

  /* `/dev/null` as a bare string would be read as the regex `dev` with the
     flags `null`, which does not compile. Escaped, it is the literal again. */
  const slashed = patternFrom("contains", "/dev/null");
  assert.equal(slashed, "/\\/dev\\/null/i");
  assert.ok(matches(slashed));
});

test("proposeRules asks for kind and body, limits `matches` to the batch, and returns the stored syntax", async () => {
  const sent = respondWith({
    proposals: [
      { kind: "regex", value: "(?i)\\bREWE\\b", category: "Groceries", bucket: "variable",
        confidence: "high", reasoning: "supermarket", matches: ["REWE Markt GmbH-Zw"] },
      { kind: "contains", value: "apotheke", category: "Pharmacy", bucket: "variable",
        confidence: "high", reasoning: "pharmacy", matches: ["Muster Apotheke"] },
      { kind: "contains", value: "   ", category: "Pharmacy", bucket: "variable",
        confidence: "low", reasoning: "empty", matches: [] },
    ],
  });

  const r = await proposeRules({
    apiKey: "k", models: ["test/model"],
    merchants: [{ label: "REWE Markt GmbH-Zw", count: 288 }, { label: "Muster Apotheke", count: 3 }],
    existingCategories: [{ name: "Groceries", bucket: "variable" }],
  });

  const item = sent[0]!.response_format.json_schema.schema.properties.proposals.items;
  assert.deepEqual(item.properties.kind.enum, ["contains", "regex"]);
  assert.equal(item.properties.pattern, undefined, "the free-text pattern field is back on the wire");
  assert.deepEqual(item.properties.matches.items.enum, ["REWE Markt GmbH-Zw", "Muster Apotheke"]);

  // The empty body is dropped rather than stored as a rule matching everything.
  assert.deepEqual(r.data.proposals.map((p) => p.pattern), ["/\\bREWE\\b/i", "apotheke"]);
  assert.equal("kind" in r.data.proposals[0]!, false, "wire fields leaked into RuleProposal");
});

test("assignCategories constrains merchant to the batch, and drops an answer outside it", async () => {
  const sent = respondWith({
    assignments: [
      { merchant: "bunq", category: "Banking fees", confidence: "high", reasoning: "bank" },
      // What gpt-5-mini actually sent before the enum. A model that ignores
      // the schema must still not reach the caller with a name it never had.
      { merchant: "REWE (288×)", category: "Groceries", confidence: "high", reasoning: "supermarket" },
    ],
  });

  const r = await assignCategories({
    apiKey: "k", models: ["test/model"],
    merchants: [{ label: "bunq", count: 332 }, { label: "REWE", count: 288 }],
    categories: [{ name: "Banking fees", bucket: "fixed" }, { name: "Groceries", bucket: "variable" }],
  });

  const item = sent[0]!.response_format.json_schema.schema.properties.assignments.items;
  assert.deepEqual(item.properties.merchant.enum, ["bunq", "REWE"]);
  assert.deepEqual(r.data.assignments.map((a) => a.merchant), ["bunq"]);
});

test("each batch carries its own merchants, not the whole list", async () => {
  const sent = respondWith({ assignments: [] });
  const merchants = Array.from({ length: 40 }, (_, i) => ({ label: `m${i}`, count: 1 }));
  await assignCategories({
    apiKey: "k", models: ["test/model"], merchants,
    categories: [{ name: "Groceries", bucket: "variable" }],
  });
  assert.equal(sent.length, 2);
  const enums = sent.map((s) => s.response_format.json_schema.schema.properties.assignments.items.properties.merchant.enum);
  assert.equal(enums[0].length, 35);
  assert.deepEqual(enums[1], ["m35", "m36", "m37", "m38", "m39"]);
});
