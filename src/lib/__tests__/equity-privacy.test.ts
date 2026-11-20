import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { AI_PROVIDER, NEWS_DISCLOSURE, NEWS_SYSTEM, newsPrompt } from "@/lib/equity-news";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/* ---------------------------------------------------------------------------
   FINANCING NEWS, THE ONE EQUITY FEATURE THAT REACHES PAST THE PROVIDER.

   Every other AI call here sends a prompt to OpenRouter and stops. Financing
   news asks OpenRouter to search, so the company name goes on to a backend
   OpenRouter picks — two hops, and the second one is invisible in the request
   unless you know to look for the plugin. These guards are here rather than in
   `equity-news.test.ts` because what they check is a property of the SOURCE:
   which files may do this, and what they are allowed to put in the message.
--------------------------------------------------------------------------- */

/** Every file that could plausibly build a model request. */
function aiSources(): string[] {
  const dir = "src/lib/ai";
  return readdirSync(join(process.cwd(), dir))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => `${dir}/${f}`);
}

test("ONLY FINANCING NEWS MAY SEARCH THE WEB", () => {
  /* The second hop is one line of request body — `plugins: [{ id: "web" }]` —
     and adding it to another task would silently turn a local-feeling feature
     into an egress. `webSearch` is a named option rather than a model suffix
     precisely so this grep is possible; see the note on `ChatOpts`. */
  const callers = aiSources().filter((f) => /\bwebSearch\s*:/.test(read(f)));
  assert.deepEqual(callers, ["src/lib/ai/financing-news.ts"],
    "another task turned on web search");

  // And the client is the only place the plugin is spelled, so the grep is total.
  const client = read("src/lib/ai/client.ts");
  assert.match(client, /plugins:\s*\[\{\s*id:\s*"web"/, "the guard is grepping for nothing");
});

test("THE MESSAGE THAT LEAVES IS THE COMPANY NAME", () => {
  /* Asserted on the source as well as on the string, because the cheap future
     change is "pass the grant too, the answers will be better" — and that edit
     looks entirely reasonable in a diff. */
  const src = read("src/lib/ai/financing-news.ts");
  assert.match(src, /user:\s*newsPrompt\(employer\.name\)/,
    "the user message is built from something other than the company name");

  const sent = newsPrompt("Acme GmbH");
  assert.ok(!/\d/.test(sent.replace("Acme GmbH", "")),
    `a figure reached the prompt: ${sent}`);
});

test("the disclosure names both hops, and the model is told not to invent a denominator", () => {
  /* "We search the web" would describe the second hop as though it were the
     first. This app has spent a great many comments earning the right to say
     what leaves the machine; the cost is saying it when the answer is awkward. */
  assert.match(NEWS_DISCLOSURE, new RegExp(AI_PROVIDER));
  assert.match(NEWS_DISCLOSURE, /search/i);
  assert.match(NEWS_DISCLOSURE, /two hops/i);
  assert.ok(!/^we search the web/i.test(NEWS_DISCLOSURE));

  /* The schema makes a share count impossible and the instruction makes it
     unattempted. The second matters on its own: a model straining against a
     strict schema fails the call, so the reader gets an error instead of news. */
  assert.match(NEWS_SYSTEM, /NEVER report, estimate or imply a share count/);
});
