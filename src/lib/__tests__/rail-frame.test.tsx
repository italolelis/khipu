import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";

mockNavigation("/transactions");

const { SectionRail } = await import("@/components/chrome/sidebar");

/* ---------------------------------------------------------------------------
   THE FRAME'S SIDEBAR, RENDERED FROM PROPS (#102).

   Markup claims, so the unit render rather than the browser: the count is there
   or it is not, the current page is the marked row, and the foot is an avatar
   rather than a Settings row. Where the pixels land stays in Playwright.
--------------------------------------------------------------------------- */

const rail = (over: Partial<Parameters<typeof SectionRail>[0]> = {}) =>
  render(<SectionRail open onToggle={() => {}} counts={{ review: 35 }} owner="Alex Muster" signedIn {...over} />);

/** The row (the link) for one section, as markup. */
const row = (html: string, href: string) =>
  html.match(new RegExp(`<a [^>]*href="${href}"[^>]*>.*?</a>`))?.[0] ?? "";

test("THE REVIEW COUNT RENDERS ON TRANSACTIONS WHILE THE QUEUE HAS ROWS", () => {
  const html = rail();
  assert.match(row(html, "/transactions"), /data-slot="rail-count"[^>]*>35</);
});

test("AND DISAPPEARS AT ZERO, leaving no empty badge behind", () => {
  const html = rail({ counts: { review: 0 } });
  assert.ok(!html.includes('data-slot="rail-count"'), "a zero count left its badge in the rail");
});

test("NO OTHER ROW CARRIES A COUNT", () => {
  const html = rail({ counts: { review: 17 } });
  assert.ok(!row(html, "/").includes("rail-count"));
  assert.equal(html.match(/data-slot="rail-count"/g)?.length, 1);
});

test("THE CURRENT PAGE IS THE MARKED ROW, and it is the only one", () => {
  const html = rail();
  assert.match(row(html, "/transactions"), /aria-current="page"/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  /* THREE SIGNALS AND NOT COLOUR ALONE: the attribute for a screen reader, the weight, and
     Khipu's own knot beside the name (ADR-0048). The knot keeps its place on every row so
     that no name moves, and is drawn on one. */
  assert.match(row(html, "/transactions"), /font-semibold/, "the current row is not set in the heavier weight");
  assert.match(row(html, "/transactions"), /data-slot="rail-knot" class="[^"]*\bbg-brand\b/, "the current row has no mark");
  assert.equal(html.match(/data-slot="rail-knot" class="[^"]*\bbg-brand\b/g)?.length, 1);
});

test("SETTINGS AND ACCOUNT ARE NOT ROWS; THE AVATAR AT THE FOOT IS THE WAY TO THEM", () => {
  const html = rail();
  assert.ok(!html.includes('href="/settings"') && !html.includes('href="/account"'),
    "a closed avatar menu must not leave a link to either in the rail");
  assert.match(html, /aria-label="Alex Muster — account menu"/);
});
