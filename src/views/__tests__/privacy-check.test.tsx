import assert from "node:assert/strict";
import { test } from "node:test";
import { privacyCheck } from "./render";

/* ---------------------------------------------------------------------------
   The privacy check itself (khipu-private#369). Every view test calls it; none is exempt.

   A CHECK THAT CANNOT FAIL LOOKS EXACTLY LIKE ONE THAT PASSES. `privacyCheck` is
   what every view test leans on to say "no amount on this page escapes the
   blur", so each refusal below is pinned by its MESSAGE against markup written
   by hand — the lesson `design-system.test.ts` records for `pageContract`: a
   mutant usually trips more than one assertion, and "it threw" cannot say which
   one is load-bearing.
--------------------------------------------------------------------------- */

const MARKED = '<span data-slot="money" tabindex="0">€1,200</span>';
const page = (body: string) => `<div data-slot="page">${body}</div>`;

const refuses = (html: string, message: RegExp) =>
  assert.throws(
    () => privacyCheck(html, "mutant"),
    (e: unknown) => e instanceof assert.AssertionError && message.test(e.message),
    `the check accepted markup it exists to refuse: ${message.source}`,
  );

test("AN AMOUNT IN TEXT OUTSIDE <Money> is refused, and the message quotes it", () => {
  refuses(page(`${MARKED}<p>needs €400 a month</p>`), /amount outside <Money>.*€400/s);
  // Glued to a marked one is still outside it.
  refuses(page(`<p>${MARKED} of which $80 is fees</p>`), /\$80/);
});

test("AN AMOUNT IN A TOOLTIP is refused too: a `title` shows on hover, which is a screen", () => {
  refuses(page(`${MARKED}<button title="€400 a year">Cash</button>`), /title.*€400/s);
});

test("A MARKER RENDERED WITHOUT PRIVACY ON is refused, so a test cannot check the off state by mistake", () => {
  refuses(page('<span data-slot="money">€1,200</span>'), /not focusable/);
});

test("A MARKER HIDDEN FROM A SCREEN READER is refused (khipu-private#369, story 18)", () => {
  refuses(page('<span data-slot="money" tabindex="0" aria-hidden="true">€1,200</span>'), /aria-hidden/);
});

test("A FIXTURE WITH NO AMOUNT AT ALL is refused, because it proves nothing", () => {
  /* The check is worth something only on a page that HAS amounts; on an empty
     fixture it passes by reading nothing. A view test runs it on its populated
     fixture, and this is what says so when it does not. */
  refuses(page("<p>Nothing recorded yet.</p>"), /no amount to check/);
});

test("WHAT IS ALLOWED: marked amounts, screen-reader-only text, and things that are not amounts", () => {
  privacyCheck(page(`${MARKED}<p>${MARKED} a month, 25% of income, 12 holdings, 2026-08-15</p>`), "fine");
  /* NOT PAINTED, SO NOT ON A SHARED SCREEN. A chart's `sr-only` list is the
     figures for a screen reader; it is never visible to anyone watching. */
  privacyCheck(page(`${MARKED}<ol class="sr-only"><li>Jul 2026: income €6,000</li></ol>`), "fine");
  // An accessible name is the reader's own assistive technology, not the screen.
  privacyCheck(page(`${MARKED}<button aria-label="Pay €40">Pay</button>`), "fine");
});

test("A NAMED EXEMPTION is skipped, and only a reason lib/privacy-exempt.ts lists", () => {
  /* The API bill is not the reader's finances, so a model call's cost may stay
     readable — but only by saying so in the markup, never by leaving it out of
     the fixture. An unlisted reason is refused, or the attribute becomes an
     escape hatch anyone can write. */
  privacyCheck(page(`${MARKED}<span data-privacy-exempt="ai-spend">model · $0.0012</span>`), "fine");
  refuses(page(`${MARKED}<span data-privacy-exempt="looks-fine">€1,200</span>`), /looks-fine/);
  /* The exemption covers its own element, not the page around it. */
  refuses(page(`${MARKED}<span data-privacy-exempt="ai-spend">$0.0012</span><p>€1,200</p>`), /€1,200/);
});
