import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, count, mockNavigation, render, text } from "./render";

mockNavigation("/");
const { FirstRun } = await import("@/views/FirstRun");

/* ---------------------------------------------------------------------------
   The first-run step in the states a person can meet it, and the words it uses.
   khipu-private#307, from khipu-private#303. The lists are the Service's own (`getFirstRun`), so what is
   asserted here is what is drawn from them, not a second copy of them.
--------------------------------------------------------------------------- */

const currencies = [{ code: "EUR", name: "Euro" }, { code: "USD", name: "US Dollar" }];
const countries = [
  { code: "DE", name: "Germany" }, { code: "XX", name: "Somewhere else" },
];
const idle = render(<FirstRun currencies={currencies} countries={countries} />);
const refused = render(
  <FirstRun currencies={currencies} countries={countries} initial={{ problem: "Pick a country from the list, or Somewhere else." }} />,
);
const words = text(idle);

test("it is one h1 on the centred card, with no hero card and no frame", () => {
  assert.equal(count(idle, "h1"), 1);
  assert.doesNotMatch(idle, /data-slot="(hero-card|page-hero)"/);
  assert.match(idle, /data-slot="auth-card"/);
  assert.doesNotMatch(idle, /data-slot="(sidebar|app-bar)"/);
});

test("idle: two questions, every option from the lists, nothing preselected", () => {
  assert.match(words, /Which currency do you keep your money in\?/);
  assert.match(words, /Which country do you live in\?/);
  for (const t of ["Euro (EUR)", "US Dollar (USD)", "Germany", "Somewhere else"]) assert.ok(words.includes(t), t);
  const selected = idle.match(/<option[^>]*selected=""[^>]*>/g) ?? [];
  assert.equal(selected.length, 2, "only the two placeholders");
  for (const o of selected) assert.match(o, /value=""/);
});

test("idle: Continue is disabled until both are answered", () => {
  assert.match(idle, /<button[^>]*disabled[^>]*>Continue<\/button>|<button[^>]*type="submit"[^>]*disabled/);
});

test("a refused save shows its message and no placeholder", () => {
  assert.match(text(refused), /Pick a country from the list, or Somewhere else\./);
  assert.doesNotMatch(text(refused), FORBIDDEN);
});

test("it uses plain words: no jargon a beginner would trip on", () => {
  assert.doesNotMatch(words, /jurisdiction|residence|pack|ISO|locale|marginal|domicile|fiscal/i);
});

test("it says what the country is for, and that Settings can change the currency", () => {
  assert.match(words, /which tax rules apply/i);
  assert.match(words, /change it later in Settings/i);
});
