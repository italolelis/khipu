import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";

/* ---------------------------------------------------------------------------
   THE PHONE'S BOTTOM BAR AND ITS HEADER'S SOURCES LINK, RENDERED FROM PROPS (#110).

   Markup claims: what the bar names, what a sheet lists and marks, what the keyboard
   is promised (a disclosure, never a dialog), and that the header's link reads the
   frame's own count. Where the pixels land at 412px, that the bar does not cover the
   last row, and that a sheet opens on a tap are `smoke.spec.ts` § the bottom bar.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const stub = (exports: Record<string, unknown>) =>
  ({ [EXPORTS_KEY]: exports }) as unknown as Parameters<typeof mock.module>[1];
mock.module("@/app/profile/actions", stub({
  setRailState: async () => ({ ok: true }),
  setPrivacyMode: async () => ({ ok: true }),
}));
mock.module("@/app/sources/actions", stub({ startSyncAll: async () => ({ message: "" }) }));
mock.module("@/app/jobs/actions", stub({ dismissJobs: async () => ({}) }));
mockNavigation("/transactions");

const { BottomBar, BarGroup } = await import("@/components/chrome/bottom-bar");
const { PhoneBar } = await import("@/components/chrome/phone-bar");
const { NAV_GROUPS } = await import("@/lib/navigation");

const money = NAV_GROUPS.find((g) => g.key === "money")!;
const sheet = (over: Partial<Parameters<typeof BarGroup>[0]> = {}) =>
  render(<BarGroup group={money} counts={{ review: 35 }} pathname="/transactions" open sheetId="s" onToggle={() => {}} onFollow={() => {}} {...over} />);
const link = (html: string, href: string) =>
  html.match(new RegExp(`<a [^>]*href="${href}"[^>]*>.*?</a>`))?.[0] ?? "";

test("THE BAR NAMES ITS DESTINATIONS, IN ORDER, AS ONE LANDMARK", () => {
  const html = render(<BottomBar counts={{ review: 0 }} />);
  assert.equal(html.match(/<nav /g)?.length, 1);
  assert.match(html, /<nav [^>]*aria-label="Destinations"/);
  const labels = [...html.matchAll(/<(?:a|button) [^>]*>.*?<span[^>]*>(?:<span[^>]*>)?([A-Za-z ]+)/g)].map((m) => m[1]!.trim());
  assert.deepEqual(labels, ["Overview", "Money", "Wealth"]);
});

test("IT IS THE PHONE'S ONLY: hidden from `sm` up, which also takes it out of the accessibility tree", () => {
  assert.match(render(<BottomBar />), /class="sm:hidden"/);
});

test("OVERVIEW IS A LINK, A GROUP IS A BUTTON THAT SAYS WHETHER ITS SHEET IS OPEN", () => {
  const html = render(<BottomBar />);
  assert.match(link(html, "/"), /Overview/);
  assert.ok(!html.includes('href="/insights"'), "the bar still links to the removed Insights page (#174)");
  for (const g of NAV_GROUPS) {
    assert.match(html, new RegExp(`<button [^>]*data-group="${g.key}"[^>]*aria-expanded="false"`));
  }
  assert.ok(!html.includes('data-slot="bottom-bar-sheet"'), "a sheet was open on first paint");
});

test("THE CURRENT PAGE IS MARKED IN A SHEET, AND ONLY THERE", () => {
  const html = sheet();
  assert.match(link(html, "/transactions"), /aria-current="page"/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
});

test("A SHEET LISTS EVERY SECTION OF ITS GROUP, FROM THE NAVIGATION TABLE", () => {
  const html = sheet();
  for (const item of money.items) {
    assert.match(link(html, item.href), new RegExp(item.label), `${item.label} is missing from the sheet`);
  }
  assert.equal(html.match(/<a /g)?.length, money.items.length);
});

test("A SHEET CARRIES THE SIDEBAR'S COUNT, from the same function, and none where there is none", () => {
  assert.match(link(sheet(), "/transactions"), /data-slot="rail-count"[^>]*>35</);
  assert.ok(!sheet({ counts: { review: 0 } }).includes("rail-count"));
});

test("A SHEET IS A DISCLOSURE, NOT A MODAL: it names the button that opens it and traps nothing", () => {
  const html = sheet();
  assert.match(html, /aria-expanded="true" aria-controls="s"|aria-controls="s"[^>]*aria-expanded="true"/);
  assert.match(html, /<div id="s" role="group"/);
  assert.ok(!html.includes("aria-modal"), "a sheet that is aria-modal asks the keyboard to be trapped in it");
  assert.ok(!html.includes('role="dialog"'));
});

test("THE PHONE HEADER'S SOURCES LINK SAYS 'Data current' AT ZERO STALE, AND HOW MANY OTHERWISE", () => {
  const link = (stale?: number) =>
    render(<PhoneBar counts={{ review: 0, stale }} />).match(/<a [^>]*data-slot="sources-status"[^>]*>.*?<\/a>/)?.[0] ?? "";
  assert.match(link(0), /href="\/sources"[^>]*>Data current</);
  assert.match(link(3), />3 out of date</);
  assert.match(link(3), /aria-label="Accounts: 3 out of date"/);
  assert.match(link(undefined), />Accounts</, "a count that was not loaded must not read as current");
});

test("THE HEADER IS THE PHONE'S: hidden from `sm` up, where the sidebar has the mark, the count and the account menu", () => {
  assert.match(render(<PhoneBar counts={{ review: 0, stale: 1 }} />), /<header data-slot="phone-bar" class="[^"]*\bsm:hidden\b/);
});
