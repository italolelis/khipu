import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  clearNews, createEmployer, listEmployers, recordNewsCheck, updateEmployer,
} from "@/lib/equity-records";
import { newsPrompt, stalenessOf } from "@/lib/equity-news";

/* ---------------------------------------------------------------------------
   Off until asked for, and honest about what asking costs.

   THE DEFAULT IS THE FEATURE. A search sends the employer's name to a model
   provider AND onward to whatever search backend that provider calls — two hops
   off a machine whose whole pitch is that the data stays on it. A feature like
   that being on by default would be the app quietly deciding something it has
   spent a great many comments promising to leave to the reader.

   AND "NOTHING FOUND" IS A RESULT. A check that writes nothing leaves "no round
   was announced" and "nobody has ever looked" rendering identically, and the
   quiet one reads as an all-clear. The coverage stamp refuses that conflation
   everywhere else; this is the same rule on a screen where it matters more.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It built its user row with the SQLite query builder off `@/db`, so
   `npm run test:pg` could not get past the first line, and
   `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The suite's
   value is that flipping one environment variable re-runs every existing
   assertion against a different database." Not one assertion below is changed;
   only where the row comes from.
--------------------------------------------------------------------------- */

const USER = "e9017600-5555-4555-8555-555555555555";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "news@example.invalid" });

const employer = (await createEmployer(scope, {
  name: "Acme GmbH",
  price: { sharePrice: 10, currency: "EUR", on: "2025-06-01", source: "round" },
}));
const rowFor = async (id: number) => (await listEmployers(scope)).find((e) => e.id === id)!;

const finding = (over: Record<string, unknown> = {}) => ({
  event: "Series C", on: "2026-03-12", url: "https://example.invalid/series-c",
  source: "Acme announced a Series C.", valuation: null, valuationCurrency: null,
  ...over,
} as Parameters<typeof recordNewsCheck>[2][number]);

/* -------------------------------- the default ------------------------------ */

test("A NEW EMPLOYER IS NOT WATCHED, AND NOTHING HAS BEEN LOOKED AT", async () => {
  /* The acceptance criterion in as many words. Asserted against a company
     recorded through the ordinary path, because a default that only holds when
     someone remembers to pass `false` is not a default. */
  const e = (await rowFor(employer));
  assert.equal(e.news.watching, false);
  assert.equal(e.news.checkedAt, null, "never looked, which is not the same as clear");
  assert.deepEqual(e.news.events, []);
});

test("…and it stays off through an unrelated edit", async () => {
  /* A price update must not turn a network feature on as a side effect. */
  (await updateEmployer(scope, employer, {
    price: { sharePrice: 12, currency: "EUR", on: "2025-06-01", source: "round" },
  }));
  assert.equal((await rowFor(employer)).news.watching, false);
});

test("turning it on is its own act, and reversible", async () => {
  (await updateEmployer(scope, employer, { watchNews: true }));
  assert.equal((await rowFor(employer)).news.watching, true);
  (await updateEmployer(scope, employer, { watchNews: false }));
  assert.equal((await rowFor(employer)).news.watching, false);
  (await updateEmployer(scope, employer, { watchNews: true }));
});

/* ------------------------------ what a check says --------------------------- */

test("A CHECK THAT FINDS NOTHING IS STILL A CHECK", async () => {
  /* Without the dated write this screen cannot tell a reader whether the silence
     means anything. */
  (await recordNewsCheck(scope, employer, [], "2026-06-01"));
  const e = (await rowFor(employer));
  assert.equal(e.news.checkedAt, "2026-06-01");
  assert.deepEqual(e.news.events, [], "and it found nothing, which is the point");
});

test("what it found is stored with its evidence", async () => {
  (await recordNewsCheck(scope, employer, [finding()], "2026-06-02"));
  const [e] = (await rowFor(employer)).news.events;
  assert.equal(e!.event, "Series C");
  assert.equal(e!.url, "https://example.invalid/series-c");
  assert.equal(e!.source, "Acme announced a Series C.");
  assert.equal(e!.foundAt, "2026-06-02", "when we heard, not when it happened");
  assert.equal(e!.on, "2026-03-12");
});

test("RE-CHECKING REFRESHES, IT DOES NOT STACK", async () => {
  /* A list that grew by one every time the reader pressed the button would make
     the feature look like it had found something new each time. */
  (await recordNewsCheck(scope, employer, [finding(), finding()], "2026-06-03"));
  assert.equal((await rowFor(employer)).news.events.length, 1);

  (await recordNewsCheck(scope, employer, [finding({ event: "Series D", on: "2026-05-01" })], "2026-06-04"));
  assert.deepEqual((await rowFor(employer)).news.events.map((e) => e.event), ["Series D"],
    "and a round that stops being reported stops being shown");
});

test("A CHECK MUST BE DATED, because an undated one cannot say it is current", async () => {
  await assert.rejects(async () => (await recordNewsCheck(scope, employer, [], "yesterday")), /dated/);
  await assert.rejects(async () => (await recordNewsCheck(scope, employer, [], "2026-02-31")), /dated/);
});

test("turning it off takes the findings with it", async () => {
  /* A reader who withdraws consent and still sees articles about their employer
     has been told the switch does something it does not. */
  (await recordNewsCheck(scope, employer, [finding()], "2026-06-05"));
  (await clearNews(scope, employer));
  const e = (await rowFor(employer));
  assert.deepEqual(e.news.events, []);
  assert.equal(e.news.checkedAt, null, "back to never looked");
});

test("the staleness the notice is written from reads off the row", async () => {
  /* The price on file is dated June 2025 and the round is March 2026, so the
     price cannot account for it — which is the entire claim the notice makes. */
  (await recordNewsCheck(scope, employer, [finding()], "2026-06-06"));
  const e = (await rowFor(employer));
  const st = stalenessOf(e.assumption, e.news.events, "2026-06-06")!;
  assert.equal(st.stale, true);
  assert.equal(st.event?.event, "Series C");
});

/* ------------------------------ what is sent -------------------------------- */

/* THE DISCLOSURE AND THE SYSTEM PROMPT ARE ASSERTED IN `equity-privacy.test.ts`,
   which is the file for what leaves the machine and already greps the source for
   who may search the web. They were duplicated here first — three copies of the
   same three regexes, which is how a rule ends up half-updated. What stays below
   is the one thing that is about this file's subject: the string built from the
   employer row this suite created. */

test("ONLY THE COMPANY NAME IS SENT", async () => {
  /* The acceptance criterion, asserted on the string that actually goes. The
     prompt is built from one argument, so there is no path by which a grant, a
     unit count or a strike could reach a provider — but "no path" is a claim
     worth pinning, because the cheapest future change is to pass more context to
     get a better answer. */
  const sent = newsPrompt((await rowFor(employer)).name);
  assert.match(sent, /Acme GmbH/);
  for (const leak of ["1000", "units", "vsop", "strike", USER, "grant"]) {
    assert.ok(!sent.toLowerCase().includes(leak.toLowerCase()),
      `the prompt carries "${leak}"`);
  }
  assert.ok(sent.length < 120, "a prompt this short cannot be hiding a portfolio");
});
