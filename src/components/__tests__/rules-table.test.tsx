import assert from "node:assert/strict";
import { test } from "node:test";
import { all, element, mockNavigation, render, text } from "@/views/__tests__/render";
import { checkPattern } from "@/lib/rules";

mockNavigation("/settings");

const { RulesTable } = await import("@/components/settings/RulesTable");

/* ---------------------------------------------------------------------------
   The ruleset, once it can be changed.

   THE HELP TEXT POINTED AT A ROUTE THAT DID NOT EXIST. This table was read-only
   and told the reader to "edit with `npm run rules`" — a script whose only
   commands are `add` and `apply`. So there was no way to edit a rule anywhere,
   CLI included, and no way to create one except from a transaction row. A
   pattern typed slightly wrong was permanent short of opening the database.

   WHAT IS ASSERTED HERE IS THE AFFORDANCE AND THE WARNING, because that is what
   a server render can see. The editor and the delete confirmation open behind a
   click, so their behaviour is asserted from their own props — the same
   boundary the split and add-category forms hit. What a save actually DOES to
   history is asserted where it is decided, in `lib/__tests__/rule-editing`.
--------------------------------------------------------------------------- */

const rule = (over: Partial<Parameters<typeof RulesTable>[0]["rules"][number]> = {}) => ({
  id: 1, priority: 30, pattern: "/rewe|lidl/i", categoryId: "groc",
  category: "Groceries", bucket: "variable", marksInternal: false, author: "reader", confirmed: true, ...over,
});

const CATS = [
  { id: "groc", name: "Groceries", bucket: "variable", parentId: null, sortOrder: 1 },
  { id: "food", name: "Food & drinks", bucket: "variable", parentId: null, sortOrder: 2 },
];

const draw = (rules = [rule()], drift: number | null = 0, driftFailed = false) =>
  render(
    <RulesTable rules={rules} txCount={12_770} categories={CATS}
      drift={drift} driftFailed={driftFailed} />,
  );

/* ------------------------------ the way in -------------------------------- */

test("EVERY VALUE IS EDITED WHERE IT SITS, the same way the categories table above does", () => {
  /* Two editing models on one page is the complaint this answers: the table
     above turns a value into its control on click, and this one opened a panel.
     Now both are the same gesture, and each cell carries the accessible name
     and the focus ring so the keyboard reaches it. */
  const html = draw([rule(), rule({ id: 2, pattern: "/amazon/i", category: "Shopping" })]);

  for (const slot of ["priority", "pattern", "rule-category"]) {
    const cells = all(html, slot);
    assert.equal(cells.length, 2, `both rows expose ${slot}`);
    assert.ok(cells[0]!.startsWith("<button"), `${slot} opens on a click`);
  }
  assert.match(html, /aria-label="Pattern of \/rewe\|lidl\/i"/);
  assert.match(html, /aria-label="Delete the rule \/rewe\|lidl\/i"/);
});

test("EVERY RULE SAYS WHO WROTE IT", () => {
  const html = draw([
    rule(),
    rule({ id: 2, pattern: "/amazon/i", author: "model", confirmed: false }),
  ]);
  const cells = all(html, "rule-author").map(text);
  assert.deepEqual(cells, ["You", "Model, unconfirmed"]);
});

test("no control is rendered until one is asked for", () => {
  /* The same reason the categories table stopped drawing sixty dropdowns. */
  const html = draw([rule(), rule({ id: 2, pattern: "/amazon/i" })]);

  assert.equal((html.match(/<select/g) ?? []).length, 0);
  assert.equal((html.match(/<input/g) ?? []).length, 1, "only the table's own filter box");
});

test("A RULE'S BUCKET IS NOT EDITABLE, because a rule does not have one", () => {
  /* It inherits whatever the category it files under has. A control there would
     imply a rule can disagree with its own category. */
  const cell = element(draw(), 'data-slot="rule-actions"');
  assert.ok(cell, "the row rendered");
  assert.equal(all(draw(), "bucket").length, 0, "no editable bucket on a rule");
});


test("A RULE CAN BE CREATED FROM THIS SCREEN, not only from a transaction row", () => {
  /* Creating one was possible only from the wand on a transaction, which is the
     wrong place to reach for when the thought is "my ruleset is wrong". */
  assert.match(text(draw()), /New rule/);
});

test("the screen no longer tells the reader to use a command that cannot do it", () => {
  /* `npm run rules` offers `add` and `apply`. It has never offered edit or
     delete, so the old description sent people to a dead end. */
  const body = text(draw());

  assert.ok(!/npm run rules/.test(body), "the CLI instruction is gone");
  assert.match(body, /retroactive/, "and is replaced by what a rule actually does");
});

/* ------------------------------ the warning ------------------------------- */

test("THE SCREEN SAYS A RULE IS RETROACTIVE, because saving one is a bulk edit", () => {
  /* A rule files every transaction already imported, not just the next one. A
     reader who thinks they are changing a setting is about to move figures on
     every other screen. */
  const body = text(draw());

  assert.match(body, /re-files every transaction already imported/);
  assert.match(body, /Lowest priority number wins/, "and which rule wins, since it decides");
});

test("a rule pointing nowhere is called out rather than shown blank", () => {
  /* Deleting a category sets its rules' category to null instead of cascading —
     a deliberate choice, and one that leaves rules which quietly stop assigning
     anything. An empty cell would read as "no category needed". */
  const html = draw([rule({ categoryId: null, category: null, bucket: null })]);

  assert.match(text(html), /unassigned/);
});

test("a rule that marks internal transfers says so instead of naming a category", () => {
  const html = draw([rule({ marksInternal: true, categoryId: null, category: null })]);

  assert.match(text(html), /internal transfer/);
});

/* --------------------------- the dangerous field -------------------------- */

test("A MALFORMED REGEX IS REFUSED, because the matcher would forgive it in silence", () => {
  /* `matches()` catches the SyntaxError and returns false so one bad rule
     cannot break a whole import. Saved through an editor doing the same, a typo
     would match nothing for ever and look exactly like a rule whose merchant
     has not turned up yet. This is the one place the two deliberately differ. */
  const bad = checkPattern("/rewe(/i");
  assert.equal(bad.ok, false);

  /* And a plain substring is never a regex, so brackets in a merchant name are
     just brackets. */
  assert.deepEqual(checkPattern("Foo (Bar) Ltd"), { ok: true });
});

/* ------------------------------- the no-op -------------------------------- */

test("an empty ruleset still renders its header and its way in", () => {
  const html = draw([]);

  assert.match(text(html), /New rule/);
  assert.equal(all(html, "rule-actions").length, 0);
});

/* -------------------------------- the drift ------------------------------- */

test("HISTORY DRIFTING FROM THE RULESET IS SHOWN, not discovered mid-edit", () => {
  /* Applying rules over history was the CLI's separate second step and nobody
     ran it — a database was found owing 1,700 rows. Left unsaid, the next
     one-character pattern fix would sweep all of them up and be credited with
     the lot. */
  const html = draw([rule()], 1_700);
  const banner = element(html, 'data-slot="rule-drift"');

  assert.ok(banner, "the drift is on the screen");
  assert.match(text(banner), /1,700 transactions are filed differently/);
  assert.match(text(banner), /Re-apply to history/);
});

test("and nothing is said when there is nothing owed", () => {
  assert.equal(element(draw([rule()], 0), 'data-slot="rule-drift"'), null);
});

test("NOR WHILE THE FIGURE IS STILL BEING WORKED OUT, which is a third state", () => {
  /* THE PAGE STOPPED COMPUTING IT. Walking the ruleset over every transaction
     was 202 ms of a 350 ms `/settings`, charged to every reader whichever panel
     they opened, so `RulesPanel` fetches it once this reading is mounted and
     the table renders before the answer lands (issue 188).

     NULL DRAWS NOTHING AND SO DOES ZERO, on purpose: an empty banner area
     while the count is unknown would be a claim nobody has checked yet. What
     must not happen is the banner appearing with a placeholder in it. */
  const html = draw([rule()], null);
  assert.equal(element(html, 'data-slot="rule-drift"'), null);
  assert.equal(element(html, 'data-slot="rule-drift-failed"'), null,
    "a figure still on its way is not a failure to fetch it");
});

test("AND A CHECK THAT FAILED SAYS SO, because silence already means `nothing is owed`", () => {
  /* THE ONE STATE A DEFERRED FIGURE ADDS THAT A PROP DID NOT HAVE. A request
     that never answered leaves the banner off the screen, which reads as "your
     history matches these rules" — a reassurance nothing checked. AGENTS.md:
     a gap in the DATA and a gap in the FINANCES are different facts and are
     said in those words. */
  const failed = element(draw([rule()], null, true), 'data-slot="rule-drift-failed"');
  assert.ok(failed, "a failed check is invisible");
  assert.match(text(failed), /could not check/i);
  assert.doesNotMatch(text(failed), /unavailable/i,
    "the reason has to name the condition, not restate the absence");
});
