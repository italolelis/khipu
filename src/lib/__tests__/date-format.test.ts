import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { getProfile, saveProfile } from "@/lib/profile";
import { dayHeading, formatDate } from "@/lib/format";
import { DATE_FORMATS, DEFAULT_PREFERENCES } from "@/lib/preferences";

/* ---------------------------------------------------------------------------
   Writing a date the way the reader asked for.

   THE DEFAULT IS THE UNAMBIGUOUS ONE, and that is the decision worth pinning.
   05.11.2025 is two different days depending on where the reader learned to
   read, so a reader who never opens the setting must never be shown a date that
   can be read two ways. Year-first is also the only spelling that sorts as text,
   which is why the tables sort on the raw value and format only for display.

   AND IT MUST NOT GO THROUGH `new Date()`. `new Date("2026-05-11")` is midnight
   UTC, so west of Greenwich it renders as the 10th — the date would be a day
   wrong for the reader most likely to notice.
--------------------------------------------------------------------------- */

/* THE FIXTURE GOES THROUGH THE PORT, WHICH IS WHY THIS FILE RUNS ON BOTH
   ADAPTERS. It used to be `db.insert(s.users)` — the SQLite query builder — and
   that one line was the whole reason a test about the profile read could not be
   run against the database production uses. `users.ensure` is the same upsert on
   either adapter, and everything below it already was. */
const USER = "da7e0000-1111-4111-8111-111111111111";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "dates@example.invalid" });

test("every offered format spells the same day differently and correctly", () => {
  const iso = "2026-05-11"; // a Monday in May, where day and month cannot be confused
  assert.equal(formatDate(iso, "iso"), "2026-05-11");
  assert.equal(formatDate(iso, "dmy-slash"), "11/05/2026");
  assert.equal(formatDate(iso, "dmy-dot"), "11.05.2026");
  assert.equal(formatDate(iso, "mdy-slash"), "05/11/2026");
  assert.equal(formatDate(iso, "long"), "11 May 2026");
});

test("the example shown in Settings is the one the formatter produces", () => {
  /* The dropdown offers "Day first — 11/05/2026". If the example and the output
     ever drift, the reader picks a format by reading a lie. */
  for (const f of DATE_FORMATS) {
    assert.equal(formatDate("2026-05-11", f.key), f.example, `${f.key} does not match its example`);
  }
});

test("the default is the spelling that cannot be misread", () => {
  assert.equal(DEFAULT_PREFERENCES.dateFormat, "iso");
  assert.equal(formatDate("2026-05-11"), "2026-05-11", "and it is what an unset caller gets");
});

test("a date is never shifted by a timezone", () => {
  /* `new Date("2026-01-01")` is midnight UTC, which is the 31st of December in
     any western timezone. Every format must give the 1st. */
  for (const f of DATE_FORMATS) {
    const out = formatDate("2026-01-01", f.key);
    assert.ok(/01|1 Jan/.test(out), `${f.key} lost a day: ${out}`);
    assert.ok(!/2025/.test(out), `${f.key} fell into the previous year: ${out}`);
  }
});

test("anything that is not a plain date is passed through untouched", () => {
  assert.equal(formatDate(""), "", "nothing in, nothing out");
  assert.equal(formatDate(null), "");
  assert.equal(formatDate(undefined), "");
  assert.equal(formatDate("2026-05", "dmy-dot"), "2026-05", "a part-date is not ours to guess at");
  assert.equal(formatDate("not a date", "long"), "not a date");
});

test("the choice survives a save and is read back", async () => {
  assert.equal((await getProfile(scope)).preferences.dateFormat, "iso", "unset means the default");
  (await saveProfile(scope, { preferences: { dateFormat: "dmy-dot" } }));
  assert.equal((await getProfile(scope)).preferences.dateFormat, "dmy-dot");

  /* And it does not clobber its neighbours: the patch merges. */
  (await saveProfile(scope, { preferences: { compactNumbers: true } }));
  assert.equal((await getProfile(scope)).preferences.dateFormat, "dmy-dot", "still set after another patch");
});

test("spelledDate writes the month out, from the string, so no zone can move the day", async () => {
  /* Wrapped's prose (review of #152): three copies of an en-GB `toLocaleDateString`
     became this one. It reads the parts off the string, as formatDate does. */
  const { spelledDate } = await import("@/lib/format");
  assert.equal(spelledDate("2025-01-01"), "1 January 2025");
  assert.equal(spelledDate("2026-08-25"), "25 August 2026");
  assert.equal(spelledDate("2026-12-31"), "31 December 2026");
  assert.equal(spelledDate("not a date"), "not a date");
});

/* ------------------------------ a day as a heading ------------------------------ */

test("A DAY'S HEADING IS SPELLED OUT, with the year only when it is not this one", () => {
  assert.equal(dayHeading("2026-12-10", "2026"), "Thursday 10 December");
  assert.equal(dayHeading("2025-12-10", "2026"), "Wednesday 10 December 2025");
  assert.equal(dayHeading("2024-02-29", "2024"), "Thursday 29 February");
});

test("and a value that is not a day is shown as it came, never as Invalid Date", () => {
  assert.equal(dayHeading("not a date", "2026"), "not a date");
});
