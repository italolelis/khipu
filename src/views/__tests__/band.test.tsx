import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { attr, children, element, mockNavigation, pageContract, render } from "./render";

mockNavigation("/");

const { Page, PageTitle } = await import("@/components/ui/page");
const { Hero } = await import("@/components/ui/hero");
const { Stat } = await import("@/components/ui/stat");
const { Group } = await import("@/components/ui/group");
const { DataTable } = await import("@/components/ui/data-table");

/* ---------------------------------------------------------------------------
   THE INK BAND AND SENTENCE-CASE LABELS (ADR-0039, #115).

   Claims about markup, at the view-render seam: the `Page` template's hero slot
   is the band, the stat row is inside it, a title route has none, and no shared
   primitive prints an uppercase or tracked label. The colour is CSS and is
   judged by looking (`npm run screens`); what a test can hold is the structure
   and the absence of the classes that made the old labels.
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

test("A ROUTE WITH A FIGURE LEADS WITH THE BAND, and the stat row is inside it", () => {
  const html = render(ledger);
  pageContract(html, "figure route");
  const band = element(html, 'data-slot="hero-card"') ?? "";
  assert.equal(attr(band, "data-band"), "ink", "the hero card is not the ink band");
  assert.ok(element(band, 'data-slot="page-hero"'), "the figure is not in the band");
  assert.equal((band.match(/data-slot="stat"/g) ?? []).length, 2, "the stat row is not inside the band");
  assert.equal((html.match(/<h1[\s>]/g) ?? []).length, 1, "the band changed which element is the h1");
});

test("A TITLE ROUTE HAS NO BAND", () => {
  /* BUILT WITH `createElement`, NOT JSX: `design-system.test.ts` reads every source file
     for a `<Page title=` shell and, finding one outside a route, fails the build. */
  const html = render(createElement(Page, { title: PageTitle({ children: "Settings" }) }));
  pageContract(html, "title route");
  assert.equal(element(html, 'data-band="ink"'), null);
  assert.ok(!html.includes("data-band"), "a title route drew a band");
  assert.equal(children(element(html, 'data-slot="page"') ?? "").length, 1);
});

test("NO SHARED PRIMITIVE PRINTS AN UPPERCASE OR TRACKED LABEL", () => {
  const html = render(ledger);
  assert.doesNotMatch(html, /\buppercase\b/, "a primitive still sets its label in capitals");
  assert.doesNotMatch(html, /tracking-(wide|wider|widest)/, "a primitive still tracks its label");
  assert.match(html, />Cash</, "the label text must reach the page as written, in sentence case");
});
