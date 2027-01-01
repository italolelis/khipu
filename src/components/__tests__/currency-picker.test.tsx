import assert from "node:assert/strict";
import { test } from "node:test";
import { globSync, readFileSync } from "node:fs";
import { mockNavigation, render } from "@/views/__tests__/render";
import { ISO_CURRENCIES, type CurrencyOption } from "@/lib/money/currency";
import { money } from "@/lib/format";
import type { Subscription } from "@/lib/subscriptions";

mockNavigation("/subscriptions");

const { currencyChoices } = await import("@/components/currency-picker");
const { SubscriptionDialog } = await import("@/components/subscriptions/SubscriptionDialog");

/* ---------------------------------------------------------------------------
   Choosing a currency, and the crash that made it a list (khipu-private#350).

   THE BUG WAS A KEYSTROKE, AND NO SERVER RENDER CAN TYPE ONE. Deleting a letter
   of "EUR" in the commitment form left "EU", and the per-year line formatted it:
   `Intl.NumberFormat` threw a RangeError and the dialog was gone. A test cannot
   press a key here, so it asserts the three things that together make that
   state unreachable instead:

     1. every code the picker can offer is one `money()` formats, so no choice
        can throw;
     2. the value on file is always among the options, so the select never shows
        one code while the form holds another;
     3. no form is left taking a currency as free text — the source guard at the
        bottom, which counts its own reach first.
--------------------------------------------------------------------------- */

const option = (code: string, over: Partial<CurrencyOption> = {}): CurrencyOption => ({
  code, name: code, convertible: true, inUse: false, ...over,
});

const OFFERED = [
  option("EUR", { name: "Euro", inUse: true }),
  option("USD", { name: "US Dollar" }),
  option("BRL", { name: "Brazilian Real", convertible: false }),
];

test("THE LABELS ARE THE ACCOUNTS SCREEN'S, and a currency with no rate says so", () => {
  assert.deepEqual(currencyChoices(OFFERED, "EUR"), [
    { value: "EUR", label: "EUR — Euro" },
    { value: "USD", label: "USD — US Dollar" },
    { value: "BRL", label: "BRL — Brazilian Real (no rate)" },
  ]);
});

test("A VALUE NOT ON THE LIST LEADS IT, rather than the select showing the first option", () => {
  /* A code ISO has since retired, stored before the list existed. Dropped, the
     select would show EUR while the form went on saving the stored code. */
  assert.deepEqual(currencyChoices(OFFERED, "HRK")[0], { value: "HRK", label: "HRK" });
  assert.equal(currencyChoices(OFFERED, "HRK").length, OFFERED.length + 1);
  // And an empty value on a form that needs one says what is missing.
  assert.deepEqual(currencyChoices(OFFERED, "")[0], { value: "", label: "Choose a currency" });
});

test("AN UNSET OPTION LEADS WHERE BLANK MEANS A DEFAULT, and covers the empty value alone", () => {
  const choices = currencyChoices(OFFERED, "", "The country's (BRL)");
  assert.deepEqual(choices[0], { value: "", label: "The country's (BRL)" });
  assert.equal(choices.filter((c) => c.value === "").length, 1);
  assert.equal(choices.length, OFFERED.length + 1);
});

test("EVERY CODE THE PICKER CAN OFFER IS ONE money() FORMATS", () => {
  /* The list `currencyOptions` builds, minus the reader's own accounts: ISO as
     this runtime knows it. A code Intl refuses would be the crash again, chosen
     from a list instead of typed. */
  const all = ISO_CURRENCIES.map((code) => option(code));
  assert.ok(all.length > 100, `only ${all.length} ISO codes; the runtime list is not what this assumes`);
  const refused = currencyChoices(all, "EUR").filter((c) => {
    try { money(1, c.value); return false; } catch { return true; }
  });
  assert.deepEqual(refused, []);
  // The half-typed value that crashed it, for contrast: it is not on the list.
  assert.throws(() => money(1, "EU"), RangeError);
  assert.equal(all.some((c) => c.code === "EU"), false);
});

/* ---------------------------------------------------------------------------
   The form that crashed, as markup.
--------------------------------------------------------------------------- */

/** The shape `views/__tests__/subscriptions.test.tsx` builds, in the currency asked for. */
const sub = (currency: string): Subscription => ({
  id: 1, userId: "u1", name: "Streaming", matchKey: `streaming|${currency}`,
  kind: "subscription", status: "active",
  categoryId: null, accountId: null,
  amount: 9.99, currency, cycle: "monthly",
  anchorOn: "2026-11-04", startedOn: null, endedOn: null,
  noticeDays: 0, minTermMonths: null, cancelAtTermOnly: false, rollover: "monthly",
  trialEndsOn: null, trialAmount: null,
  annualPrice: null, cancelUrl: null, reference: null, providerContact: null,
  domain: null, termsSource: "you", termsNote: null, note: null,
  createdAt: 1_760_000_000, updatedAt: 1_760_000_000,
  observed: {
    charges: 1, first: "2026-10-04", last: "2026-10-04",
    lifetimePaid: 9.99, priceRose: null, overdueDays: 0,
  },
  effectiveAmount: 9.99, decision: null, committedUntil: null,
  perYear: 119.88, perMonth: 9.99,
});

const currencySelect = (existing: Subscription | null) => {
  const html = render(
    <SubscriptionDialog
      existing={existing} categories={[]} accounts={[]} currencies={OFFERED}
      onClose={() => {}} onSaved={() => {}}
    />,
  );
  const hit = /<select[^>]*data-slot="currency-picker"[\s\S]*?<\/select>/.exec(html)?.[0];
  assert.ok(hit, "the commitment form has no currency picker");
  return hit;
};

const selectedIn = (select: string) =>
  /<option value="([^"]*)"[^>]*\sselected/.exec(select)?.[1] ?? null;

test("THE COMMITMENT FORM CHOOSES A CURRENCY FROM A LIST, on the code it was saved in", () => {
  assert.equal(selectedIn(currencySelect(null)), "EUR");
  assert.equal(selectedIn(currencySelect(sub("USD"))), "USD");
  // A stored code the list lacks is shown, chosen, rather than replaced.
  const stray = currencySelect(sub("HRK"));
  assert.equal(selectedIn(stray), "HRK");
  assert.match(stray, /<option value="HRK"/);
});

/* ---------------------------------------------------------------------------
   No form takes a currency as free text.

   READ FROM THE SOURCE because six of the seven forms open only after a click,
   which no server render reaches. Each `<Field label="Currency">` must hold the
   picker, and nothing may be a three-character text box — the shape every one
   of the seven had. It counts what it found first: a guard that matched nothing
   would pass over a regression as readily as over a fix. Six now: the state
   provision form went with Goals (#173).
--------------------------------------------------------------------------- */

const SOURCES = globSync("src/{components,views}/**/*.tsx").filter((f) => !f.includes("__tests__"));

test("EVERY CURRENCY FIELD IS THE PICKER, AND NO THREE-LETTER TEXT BOX IS LEFT", () => {
  const fields: Array<{ file: string; body: string }> = [];
  const boxes: string[] = [];
  for (const file of SOURCES) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/<Field label="Currency"[\s\S]*?<\/Field>/g)) fields.push({ file, body: m[0] });
    if (/maxLength=\{3\}/.test(src)) boxes.push(file);
  }
  assert.equal(new Set(fields.map((f) => f.file)).size, 6, `found currency fields in ${fields.map((f) => f.file).join(", ")}`);
  const loose = fields.filter((f) => !f.body.includes("<CurrencyPicker") || f.body.includes("<input"));
  assert.deepEqual(loose.map((f) => f.file), []);
  assert.deepEqual(boxes, []);
});
