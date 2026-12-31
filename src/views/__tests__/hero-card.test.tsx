import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, Fragment } from "react";
import { attr, children, element, mockNavigation, pageContract, render } from "./render";

mockNavigation("/");

const { Page, PageTitle } = await import("@/components/ui/page");
const { Hero } = await import("@/components/ui/hero");
const { Stat } = await import("@/components/ui/stat");
const { Group } = await import("@/components/ui/group");
const { DataTable } = await import("@/components/ui/data-table");

/* ---------------------------------------------------------------------------
   THE CLAIM AND WHAT QUALIFIES IT ARE ONE ELEMENT, AND LABELS ARE SENTENCE CASE
   (ADR-0048; the element was an ink band before it).

   Claims about markup, at the view-render seam: the figure and the stat row share the
   hero card, the card paints no ground of its own, a title route has none, and no shared
   primitive prints an uppercase or tracked label. The colour is CSS and is judged by
   looking (`npm run screens`); what a test can hold is the structure and the absence of
   the classes that made the old labels.
--------------------------------------------------------------------------- */

const ledger = (
  <Page
    hero={<Hero label="Net worth" value="€10,000" note="2 accounts" />}
    stats={<><Stat label="Cash" value="€2,000" /><Stat label="Investments" value="€8,000" /></>}
  >
    <Group label="Accounts"><p>one</p></Group>
    <DataTable
      rows={[{ id: 1, name: "Checking" }]}
      columns={[{ key: "name", header: "Name", render: (r: { id: number; name: string }) => r.name }]}
      rowKey={(r: { id: number }) => String(r.id)}
    />
  </Page>
);

test("A ROUTE WITH A FIGURE LEADS WITH ITS CARD, and the stat row is inside it", () => {
  const html = render(ledger);
  pageContract(html, "figure route");
  const card = element(html, 'data-slot="hero-card"') ?? "";
  assert.ok(element(card, 'data-slot="page-hero"'), "the figure is not in the card");
  assert.equal((card.match(/data-slot="stat"/g) ?? []).length, 2, "the stat row is not inside the card");
  assert.equal((html.match(/<h1[\s>]/g) ?? []).length, 1, "the card changed which element is the h1");
});

test("NOTHING PAINTS A GROUND OR A BOX ROUND THE FIGURE, nor round a section", () => {
  /* The page is one white surface and space separates its questions. A border or a fill on
     either element is the box coming back. */
  const html = render(ledger);
  assert.doesNotMatch(html, /data-band/, "the ink band is back");
  for (const slot of ["hero-card", "card"]) {
    const el = element(html, `data-slot="${slot}"`);
    if (slot === "hero-card") assert.ok(el);
    assert.doesNotMatch(attr(el ?? "", "class") ?? "", /(^|\s)(border|bg-|shadow|ring-)/, `${slot} draws a box`);
  }
});

test("A NOTICES SLOT WITH NOTHING IN IT IS NOT DRAWN", () => {
  /* `notices={<>{flash && …}</>}` is a truthy fragment, and its empty box left every quiet
     page a double gap under its figure. */
  const quiet = (notices: unknown) => render(createElement(Page, {
    hero: createElement(Hero, { label: "Net worth", value: "€1" }), notices: notices as never,
  }));
  assert.equal(element(quiet(createElement(Fragment, null, false, null)), 'data-slot="page-notices"'), null);
  assert.ok(element(quiet(createElement(Fragment, null, false, createElement("p", null, "a caveat"))), 'data-slot="page-notices"'));
});

test("A TITLE ROUTE HAS NO CARD", () => {
  /* BUILT WITH `createElement`, NOT JSX: `design-system.test.ts` reads every source file
     for a `<Page title=` shell and, finding one outside a route, fails the build. */
  const html = render(createElement(Page, { title: PageTitle({ children: "Settings" }) }));
  pageContract(html, "title route");
  assert.equal(element(html, 'data-slot="hero-card"'), null);
  assert.equal(children(element(html, 'data-slot="page"') ?? "").length, 1);
});

test("NO SHARED PRIMITIVE PRINTS AN UPPERCASE OR TRACKED LABEL", () => {
  const html = render(ledger);
  assert.doesNotMatch(html, /\buppercase\b/, "a primitive still sets its label in capitals");
  assert.doesNotMatch(html, /tracking-(wide|wider|widest)/, "a primitive still tracks its label");
  assert.match(html, />Cash</, "the label text must reach the page as written, in sentence case");
});
