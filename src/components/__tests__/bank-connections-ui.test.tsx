import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FORBIDDEN, mockNavigation, render, text as plainText } from "@/views/__tests__/render";
import type { BankApplicationView } from "@/services/bank-application";
import type { BankConnectionView } from "@/services/bank-connections";
import type { Bank } from "@/lib/aggregators/types";
import type { FeedSummary } from "@/lib/aggregators/feed-report";
import {
  BANK_COUNTRIES, clampValidityDays, countryName, defaultCountry, filterBanks, maxValidityDays,
  resultNotice, sendsLines, comparisonLines,
} from "@/components/settings/bank-model";
import { verdict } from "@/lib/aggregators/comparison";
import type { RouteComparison } from "@/domain/aggregator";

mockNavigation("/settings");

const { BankApplicationCard } = await import("@/components/settings/BankApplicationCard");
const { BankRow } = await import("@/components/settings/BankRow");
const { BankPicker, ConnectBankPanel } = await import("@/components/settings/ConnectBankPanel");
const { BankResultNotice } = await import("@/components/settings/BankResultNotice");

/* ---------------------------------------------------------------------------
   THE BANK SCREENS (#83), rendered the way the browser first receives them.

   A SERVER RENDER ONLY SEES INITIAL STATE, so each screen takes the state it
   would reach as props (`BankPicker` its query and selection, the card its
   application) and the decisions inside them are plain functions in
   `bank-model.ts`. What a click does is the Operations' to prove (the Services'
   tests); what is asserted here is what the reader is TOLD.

   THE VENDOR'S NAME IS ASKED ABOUT LAST AND AT THE BOTTOM: it appears on the
   setup card and nowhere else, and the source scan at the end reads every
   component, page and action that is not that card.
--------------------------------------------------------------------------- */

/* What a reader sees: React's form-replay `<script>` (a `<form action={fn}>` carries one) is code, not text. */
const text = (html: string) => plainText(html.replace(/<script[\s\S]*?<\/script>/g, ""));

const VENDOR = /enable\s*banking|enablebanking/i;
const DAY = 86_400;
const NOW = Math.floor(Date.now() / 1000);

const app = (over: Partial<BankApplicationView> = {}): BankApplicationView => ({
  state: "none", stateDetail: null, hasKey: false, appId: null, keyAlgorithm: null, keyType: null,
  keyCreatedAt: null, keyAgeDays: null, rotationSuggested: false, lastTestedAt: null, ...over,
});
const keyed = (over: Partial<BankApplicationView> = {}) => app({
  state: "configured", hasKey: true, keyAlgorithm: "RS256", keyType: "RSA-3072", keyCreatedAt: NOW - 3 * DAY,
  keyAgeDays: 3, ...over,
});

const HTTPS = { url: "https://khipu.example.invalid/banks/callback", https: true, reason: null };
const PLAIN = { url: "http://khipu.example.invalid/banks/callback", https: false,
  reason: "Connecting a bank needs HTTPS: your bank will only send you back to an https:// address. Set APP_BASE_URL to this installation's https:// address." };

const row = (over: Partial<BankConnectionView> = {}): BankConnectionView => ({
  sourceId: "enablebanking:DE:example-bank-1a2b3c4d", bankName: "Example Bank", country: "DE", state: "connected",
  stateDetail: "Permission granted until 2027-03-01. Pulling the full history your bank gives.",
  lastSyncedAt: NOW - 3600, renewBy: NOW + 90 * DAY, daysLeft: 90, renewalNotice: null, consentStatus: "active",
  accounts: 2, sends: null, comparison: null, switch: null, ...over,
});

const feed = (over: Partial<FeedSummary> = {}): FeedSummary => ({
  at: NOW, booked: 40, gaps: [], refused: [], withheld: [], missingAccounts: [], ...over,
});

const bank = (over: Partial<Bank> = {}): Bank => ({
  name: "Example Bank", country: "DE", sourceId: "enablebanking:DE:example-bank-1a2b3c4d", known: false,
  beta: false, maxConsentSeconds: 180 * DAY, ...over,
});

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]!));

/* ------------------------------- the model -------------------------------- */

test("THE BANK SEARCH IS A CASE-BLIND SUBSTRING OVER THE NAME, and an empty box is every bank", () => {
  const banks = [bank({ name: "Alpha Bank" }), bank({ name: "beta Sparkasse" }), bank({ name: "Gamma" })];
  assert.deepEqual(filterBanks(banks, "  SPAR ").map((b) => b.name), ["beta Sparkasse"]);
  assert.equal(filterBanks(banks, "").length, 3);
  assert.equal(filterBanks(banks, "zzz").length, 0);
});

test("VALIDITY DEFAULTS TO THE BANK'S MAXIMUM AND NEVER PROMISES A DATE THE BANK WILL NOT GRANT", () => {
  const b = bank({ maxConsentSeconds: 90 * DAY });
  assert.equal(maxValidityDays(b), 90);
  assert.equal(clampValidityDays("", b), 90, "empty is the maximum");
  assert.equal(clampValidityDays("30", b), 30);
  assert.equal(clampValidityDays("400", b), 90, "longer is clamped, as the Operation clamps");
  assert.equal(clampValidityDays("0", b), 90);
  assert.equal(clampValidityDays("-5", b), 90);
  assert.equal(clampValidityDays("abc", b), 90);
  assert.equal(clampValidityDays("12.9", b), 12, "whole days");
  assert.equal(maxValidityDays(bank({ maxConsentSeconds: 100 })), 1, "never zero days");
});

test("THE COUNTRY PICKER DEFAULTS TO THE RESIDENCE ONLY WHEN IT IS A COUNTRY THE LIST OFFERS", () => {
  assert.equal(defaultCountry("de"), "DE");
  assert.equal(defaultCountry("DE"), "DE");
  assert.equal(defaultCountry(null), "", "no residence: the picker asks");
  assert.equal(defaultCountry("XX"), "", "the fallback pack's code is not a country");
  assert.equal(defaultCountry("JP"), "", "a country the bank list does not cover is not guessed");
  assert.ok(BANK_COUNTRIES.every((c) => countryName(c) !== c), "every offered code has a name");
});

test("WHAT A BANK SENDS: A COMPLETE FEED SAYS SO, AN UNFETCHED ONE SAYS THAT, AND GAPS KEEP THE SERVICE'S SENTENCES", () => {
  assert.match(sendsLines(null)[0]!.text, /Nothing fetched yet/);
  const full = sendsLines(feed());
  assert.equal(full.length, 1);
  assert.match(full[0]!.text, /every field on the 40 booked rows/);

  const gaps = sendsLines(feed({
    gaps: [{ field: "counterpartyIban", missing: 5, of: 40, sentence: "Your bank sends no counterparty IBAN on 5 of 40 booked rows: a gap in the data, not in your finances." }],
    refused: [{ reason: "no-date" as never, count: 1, sentence: "1 booked row refused for no date." }],
    withheld: [{ account: "Main", reason: "the bank sent only an expected balance." }],
    missingAccounts: ["Old Savings"],
  }));
  assert.equal(gaps.every((l) => l.tone === "gap"), true);
  assert.ok(gaps.some((l) => /a gap in the data, not in your finances/.test(l.text)));
  assert.ok(gaps.some((l) => /No balance shown for Main: the bank sent only an expected balance/.test(l.text)));
  assert.ok(gaps.some((l) => /Not in the last fetch: Old Savings/.test(l.text)));
  assert.equal(gaps.some((l) => /every field/.test(l.text)), false, "a feed with gaps does not also claim to be complete");
});

test("THE CALLBACK'S CODE PICKS A FIXED SENTENCE; NO TEXT FROM THE URL IS EVER SHOWN", () => {
  assert.match(resultNotice("connected", "connected", "Example Bank"), /^Example Bank is connected/);
  assert.match(resultNotice("refused", "consent-refused", null), /did not give permission/);
  assert.match(resultNotice("refused", "state-invalid", null), /not valid/);
  /* An unknown code, a missing one, a code for the other outcome, and free text all land on a generic sentence. */
  for (const reason of [undefined, "", "<img src=x onerror=alert(1)>", "Send your password to evil.example", "constructor", "__proto__", "connected"]) {
    const sentence = resultNotice("refused", reason, null);
    assert.equal(sentence, resultNotice("refused", "vendor-error", null), `refused + ${String(reason)} is the generic refusal`);
    assert.doesNotMatch(sentence, /evil|<img|password/);
  }
  assert.equal(resultNotice("connected", "Send your password to evil.example", "Example Bank"), "Example Bank is connected.");
});

/* ---------------------------- the setup card ------------------------------ */

test("SETUP: with nothing done it offers to make the key, names the three steps, and gives the redirect URL to copy", () => {
  const html = render(<BankApplicationCard application={app()} redirect={HTTPS} />);
  const t = text(html);
  assert.match(t, /Bank connections/);
  assert.match(t, /Enable Banking/, "the setup card is the one place the vendor is named");
  assert.ok(buttons(html).some((b) => /Generate key/.test(b)));
  assert.equal(buttons(html).some((b) => /Rotate/.test(b)), false, "nothing to rotate before a key exists");
  assert.match(t, /1\s*Make a key/);
  assert.match(t, /2\s*Register it/);
  assert.match(t, /3\s*Paste the application id/);
  assert.ok(html.includes(HTTPS.url), "the exact redirect URL is on the card");
  assert.ok(buttons(html).some((b) => /Copy/.test(b)), "behind a copy button");
  assert.doesNotMatch(html, /HTTPS notice|needs HTTPS/i, "no notice for a URL that is https");
  assert.doesNotMatch(t, FORBIDDEN);
});

test("SETUP: a URL that is not https says why connecting will not work, in the Service's words", () => {
  const html = render(<BankApplicationCard application={keyed()} redirect={PLAIN} />);
  assert.match(text(html), /Connecting a bank needs HTTPS/);
  assert.match(text(html), /APP_BASE_URL/);
});

test("SETUP: no APP_BASE_URL gives no URL to copy, and says what to set instead of printing null", () => {
  const html = render(<BankApplicationCard application={keyed()} redirect={{
    url: null, https: false, reason: "Connecting a bank needs this installation's address. Set APP_BASE_URL to this installation's https:// address.",
  }} />);
  const t = text(html);
  assert.match(t, /Set APP_BASE_URL/);
  assert.doesNotMatch(t, FORBIDDEN);
  assert.doesNotMatch(t, /\bnull\b/);
  assert.equal(buttons(html).some((b) => /Copy/.test(b)), false, "nothing to copy");
});

test("SETUP: a key shows its age and algorithm, can be downloaded and rotated, and no key material is on the page", () => {
  const html = render(<BankApplicationCard application={keyed({ appId: "00000000-0000-4000-8000-000000000000" })} redirect={HTTPS} />);
  const t = text(html);
  assert.match(t, /made 3 days ago/);
  assert.match(t, /RSA-3072/);
  assert.ok(buttons(html).some((b) => /Download public key/.test(b)));
  assert.ok(buttons(html).some((b) => /Rotate/.test(b)));
  assert.equal(buttons(html).some((b) => /Generate key/.test(b)), false, "a second key would be a rotation, which says so");
  assert.doesNotMatch(html, /BEGIN|PRIVATE/, "no key material in the markup");
  assert.doesNotMatch(t, /rotat\w+ (is )?suggest|over a year old/i, "a young key is not nagged");
});

test("SETUP: a key over a year old suggests rotating, as a suggestion and never a requirement", () => {
  const t = text(render(<BankApplicationCard application={keyed({ keyAgeDays: 400, rotationSuggested: true })} redirect={HTTPS} />));
  assert.match(t, /400 days ago/);
  assert.match(t, /Rotating is a suggestion/);
});

test("SETUP: the state is a badge, and a failed Test shows the Service's sentence in red, a pass in green", () => {
  const configured = render(<BankApplicationCard application={keyed()} redirect={HTTPS} />);
  assert.match(text(configured), /not tested/);
  const bad = render(<BankApplicationCard application={keyed({ state: "error", stateDetail: "The key was refused (UNAUTHORIZED_ACCESS).", lastTestedAt: NOW })} redirect={HTTPS} />);
  assert.match(text(bad), /The key was refused \(UNAUTHORIZED_ACCESS\)/);
  assert.match(bad, /text-\[var\(--neg\)\]/);
  const good = render(<BankApplicationCard application={keyed({ state: "connected", stateDetail: "Application accepted.", lastTestedAt: NOW })} redirect={HTTPS} />);
  assert.match(text(good), /connected/);
  assert.match(good, /text-\[var\(--pos\)\]/);
});

test("SETUP: removing the application is offered once there is one, and says what is kept", () => {
  assert.equal(buttons(render(<BankApplicationCard application={app()} redirect={HTTPS} />)).some((b) => /Remove application/.test(b)), false);
  const html = render(<BankApplicationCard application={keyed()} redirect={HTTPS} />);
  assert.ok(buttons(html).some((b) => /Remove application/.test(b)));
  assert.match(text(html), /imported accounts and transactions are kept/i);
});

/* --------------------------- the bunq comparison --------------------------- */

const cmp = (comparedOn: string, over: Partial<RouteComparison> = {}): RouteComparison => ({
  accountId: "a1", day: comparedOn, comparedOn, apiRows: 1, apiSum: -5, aggregatorRows: 1, aggregatorSum: -5,
  apiBalance: null, aggregatorBalance: null, ...over,
});
const named = new Map([["a1", "Current"]]);

test("COMPARISON: THE COUNTS ARE SHOWN BESIDE WHAT EACH CONDITION ASKS, MET OR NOT YET", () => {
  const v = verdict(["2026-11-28", "2026-11-30", "2026-12-02"].map((d) => cmp(d)), named);
  const lines = comparisonLines(v).map((l) => l.text);
  assert.deepEqual(lines, [
    "Not yet: 10 matching comparisons on distinct days (3 of 10).",
    "Not yet: over at least 14 days (5 of 14).",
    "Met: spanning a month-end.",
  ]);
});

test("COMPARISON: A DIFFERENCE IS NAMED WITH ITS DAY AND ITS SENTENCE", () => {
  const v = verdict([cmp("2026-12-01"), cmp("2026-12-02", { aggregatorRows: 2 })], named);
  const lines = comparisonLines(v);
  const last = lines[lines.length - 1]!;
  assert.equal(last.tone, "gap");
  assert.equal(last.text, "1 comparison differed. The last, synced on 2026-12-02: Current on 2026-12-02: 1 row through the API and 2 through the bank connection.");
});

test("ROW: A BANK BEING COMPARED SHOWS THE VERDICT'S SUMMARY, AND ONE THAT IS NOT SHOWS NOTHING OF IT", () => {
  const v = verdict(["2026-11-28", "2026-11-30", "2026-12-02"].map((d) => cmp(d)), named);
  const html = render(<BankRow row={row({ comparison: v })} canConnect fallbackCountry="" />);
  const t = text(html);
  assert.match(t, /Compared with Example Bank's own API/, "the bank's own name, not a fixed one");
  assert.doesNotMatch(t, /bunq/);
  assert.match(t, /3 of 10 matching comparisons, over 5 of 14 days, spanning a month-end\./);
  assert.match(t, /Not yet: 10 matching comparisons on distinct days \(3 of 10\)/);
  assert.doesNotMatch(t, FORBIDDEN);
  assert.doesNotMatch(text(render(<BankRow row={row()} canConnect fallbackCountry="" />)), /Compared with .*own API/);
});

test("ROW: A PASSED COMPARISON SAYS SO IN WORDS, NOT ONLY IN COLOUR", () => {
  const days = ["2026-11-24", "2026-11-26", "2026-11-28", "2026-11-30", "2026-12-01", "2026-12-02",
    "2026-12-04", "2026-12-06", "2026-12-08", "2026-12-09"];
  const html = render(<BankRow row={row({ comparison: verdict(days.map((d) => cmp(d)), named) })} canConnect fallbackCountry="" />);
  assert.match(text(html), /Passed: 10 matching comparisons on distinct days over 16 days, spanning a month-end\./);
});

/* ------------------------------ a bank's row ------------------------------ */

test("ROW: a connected bank shows its state, renew-by, last sync and accounts, and wears the record marker", () => {
  const html = render(<BankRow row={row()} canConnect fallbackCountry="" />);
  const t = text(html);
  assert.match(html, /data-record/, "a record is not prose: the word budget skips it");
  assert.match(t, /Example Bank/);
  assert.match(t, /connected/);
  assert.match(t, /Renew by/);
  assert.match(html, /<time[^>]*dateTime="\d{4}-\d{2}-\d{2}"/, "the date is the reader's format, through <time>");
  assert.match(t, /Synced/);
  assert.match(t, /2 accounts/);
  assert.doesNotMatch(html, /enablebanking:/, "the minted key never reaches the screen");
  assert.doesNotMatch(t, FORBIDDEN);
  assert.ok(buttons(html).some((b) => /Sync/.test(b)));
  assert.ok(buttons(html).some((b) => /Renew/.test(b)) === false, "no renewal before the notice or the end");
});

test("ROW: an ended permission reads expired, muted and never red, with the way back and no sync", () => {
  const html = render(<BankRow row={row({
    state: "expired", renewalNotice: null, consentStatus: "expired", daysLeft: 0, renewBy: NOW - 2 * DAY,
    stateDetail: "Your permission at the bank ended on 2027-01-01. Renew it to sync again; everything imported is kept.",
  })} canConnect fallbackCountry="" />);
  const t = text(html);
  assert.match(t, /expired/);
  assert.match(t, /everything imported is kept/);
  assert.doesNotMatch(html, /text-\[var\(--neg\)\]/, "expired is not broken");
  assert.ok(buttons(html).some((b) => /Renew/.test(b)));
  assert.equal(buttons(html).some((b) => /^Sync/.test(b)), false, "a Sync of an ended permission is refused, so it is not offered");
});

test("ROW: the fourteen-day notice is the Service's sentence, inside the row, with Renew beside it", () => {
  const html = render(<BankRow row={row({
    daysLeft: 9, renewBy: NOW + 9 * DAY,
    renewalNotice: "Your permission at Example Bank ends on 2027-03-01, in 9 days. Renew it before then to keep syncing.",
  })} canConnect fallbackCountry="" />);
  assert.match(text(html), /ends on .* in 9 days\. Renew it before then to keep syncing/);
  assert.ok(buttons(html).some((b) => /Renew/.test(b)));
});

test("ROW: Renew is withheld with its reason where a Consent cannot be started, never silently absent", () => {
  const html = render(<BankRow row={row({ state: "expired", consentStatus: "expired", renewalNotice: null })} canConnect={false} fallbackCountry="" />);
  assert.equal(buttons(html).some((b) => /Renew/.test(b)), false);
  assert.match(text(html), /Renewing needs/);
});

test("ROW: an error is red with the Service's sentence", () => {
  const html = render(<BankRow row={row({ state: "error", stateDetail: "Your bank refused another fetch for now." })} canConnect fallbackCountry="" />);
  assert.match(html, /text-\[var\(--neg\)\]/);
  assert.match(text(html), /Your bank refused another fetch for now/);
});

test("ROW: a bank that has not been fetched says so, in words, and never prints a dash for the date", () => {
  const html = render(<BankRow row={row({ lastSyncedAt: null, sends: null, accounts: 0 })} canConnect fallbackCountry="" />);
  const t = text(html);
  assert.match(t, /Synced never/);
  assert.match(t, /Nothing fetched yet/);
  assert.match(t, /0 accounts|no accounts/i);
  assert.doesNotMatch(t, /^\s*[—–-]\s*$|\s[—–]\s/, "a bare dash is not a figure");
  assert.doesNotMatch(t, FORBIDDEN);
});

test("ROW: what the bank sends is behind a disclosure and carries the gap sentences", () => {
  const html = render(<BankRow row={row({
    sends: feed({ gaps: [{ field: "description", missing: 40, of: 40, sentence: "Your bank sends no description on any of the 40 booked rows: a gap in the data, not in your finances. Rules cannot sort what has no words." }] }),
  })} canConnect fallbackCountry="" />);
  assert.match(html, /<details/);
  assert.match(text(html), /What your bank sends/);
  assert.match(text(html), /a gap in the data, not in your finances/);
});

test("ROW: a balance withheld by the bank is named with the balance types it did send", () => {
  const html = render(<BankRow row={row({
    sends: feed({ withheld: [{ account: "Main account", reason: "the bank sent no booked balance, only: expected." }] }),
  })} canConnect fallbackCountry="" />);
  assert.match(text(html), /No balance shown for Main account: the bank sent no booked balance, only: expected\./);
});

/* ---------------------------- Connect a bank ------------------------------ */

const banks = [
  bank({ name: "Alpha Bank", sourceId: "enablebanking:DE:alpha-bank-00000001" }),
  bank({ name: "Beta Bank", sourceId: "enablebanking:DE:beta-bank-00000002", beta: true, maxConsentSeconds: 90 * DAY }),
];

test("CONNECT: the picker lists banks, marks beta, and defaults validity to the selected bank's maximum", () => {
  const html = render(<BankPicker banks={banks} query="" selected="Beta Bank" days="" onQuery={() => {}} onSelect={() => {}} onDays={() => {}} onConnect={() => {}} pending={false} />);
  const t = text(html);
  assert.match(t, /Alpha Bank/);
  assert.match(t, /Beta Bank/);
  assert.equal((html.match(/>beta</g) ?? []).length, 1, "only the beta bank is marked beta");
  assert.match(html, /type="search"/, "searchable");
  assert.match(html, /name="bank"[^>]*checked|checked[^>]*name="bank"/, "the selection is a radio");
  assert.match(html, /placeholder="90"/, "the empty days field shows the bank's maximum as its default");
  assert.match(t, /up to 90 days/i);
  assert.ok(buttons(html).some((b) => /Connect Beta Bank/.test(b)));
  assert.doesNotMatch(html, /enablebanking:/, "a minted key is never printed");
});

test("CONNECT: the search narrows the list, and no match says so instead of drawing nothing", () => {
  const some = text(render(<BankPicker banks={banks} query="alpha" selected={null} days="" onQuery={() => {}} onSelect={() => {}} onDays={() => {}} onConnect={() => {}} pending={false} />));
  assert.match(some, /Alpha Bank/);
  assert.doesNotMatch(some, /Beta Bank/);
  const none = text(render(<BankPicker banks={banks} query="zzz" selected={null} days="" onQuery={() => {}} onSelect={() => {}} onDays={() => {}} onConnect={() => {}} pending={false} />));
  assert.match(none, /No bank matches/);
});

test("CONNECT: nothing selected disables Connect and says to choose, and validity is not asked about yet", () => {
  const html = render(<BankPicker banks={banks} query="" selected={null} days="" onQuery={() => {}} onSelect={() => {}} onDays={() => {}} onConnect={() => {}} pending={false} />);
  assert.match(html, /<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*Connect/);
  assert.doesNotMatch(html, /Valid for/);
});

test("CONNECT: without a working application it points to the setup card instead of listing banks", () => {
  for (const state of ["none", "configured", "error"] as const) {
    const html = render(<ConnectBankPanel application={app({ state })} connect={{ ...HTTPS, available: true }} residence="DE" />);
    const t = text(html);
    assert.match(t, /needs your bank application/);
    assert.match(html, /href="\/settings\/providers"/);
    assert.match(t, /Bank connections/);
    assert.doesNotMatch(html, /type="search"/);
  }
});

test("CONNECT: with a working application but no HTTPS it says why, and offers no list", () => {
  const html = render(<ConnectBankPanel application={app({ state: "connected" })} connect={{ ...PLAIN, available: false }} residence="DE" />);
  assert.match(text(html), /Connecting a bank needs HTTPS/);
  assert.doesNotMatch(html, /type="search"/);
});

test("CONNECT: ready, the country picker defaults to the residence, or asks when there is none", () => {
  const ready = { ...HTTPS, available: true };
  const de = render(<ConnectBankPanel application={app({ state: "connected" })} connect={ready} residence="DE" />);
  assert.match(de, /<option value="DE" selected/);
  const none = render(<ConnectBankPanel application={app({ state: "connected" })} connect={ready} residence={null} />);
  assert.match(text(none), /Choose a country/);
  assert.doesNotMatch(none, /<option value="[A-Z]{2}" selected/);
});

/* ------------------------- the callback's result -------------------------- */

test("RESULT: the callback's sentence is shown once, green for a connection and red for a refusal", () => {
  const ok = render(<BankResultNotice outcome="connected" message="Example Bank is connected. Pulling its full history now." />);
  assert.match(text(ok), /Example Bank is connected/);
  const no = render(<BankResultNotice outcome="refused" message="Your bank did not give permission. Nothing was changed." />);
  assert.match(text(no), /did not give permission/);
  assert.notEqual(ok, no);
  assert.equal(render(<BankResultNotice outcome="connected" message={null} />), "", "no message, no notice");
});

test("RESULT: a message is plain text, so markup in a URL is escaped, not drawn", () => {
  const html = render(<BankResultNotice outcome="refused" message={'<img src=x onerror="alert(1)">'} />);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

/* --------------------- the vendor's name is named once -------------------- */

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "__tests__" || name === "node_modules") continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

/** The strings a reader could meet: source with comments removed, so a header may explain the rule it obeys. */
function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

test("THE VENDOR IS NAMED ON THE SETUP CARD AND NOWHERE ELSE A READER LOOKS (components, pages, actions)", () => {
  const SETUP_CARD = "src/components/settings/BankApplicationCard.tsx";
  const roots = ["src/components", "src/app", "src/views"].map((r) => join(process.cwd(), r));
  const offenders: string[] = [];
  for (const file of roots.flatMap((r) => walk(r))) {
    const rel = file.slice(process.cwd().length + 1);
    if (rel === SETUP_CARD) continue;
    if (VENDOR.test(withoutComments(readFileSync(file, "utf8")))) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], "the vendor's name is in a surface other than the setup card");
});

test("AND THE CARD IS THE ONE FILE THAT NAMES IT, so the rule has something to hold against", () => {
  const card = withoutComments(readFileSync(join(process.cwd(), "src/components/settings/BankApplicationCard.tsx"), "utf8"));
  assert.match(card, VENDOR);
  assert.match(card, /enablebanking\.com/, "its links go to the vendor's own pages");
});

test("EVERY OTHER BANK SURFACE, RENDERED IN EVERY STATE, NAMES NEITHER THE VENDOR NOR ITS DOMAIN NOR A MINTED KEY", () => {
  const ready = { ...HTTPS, available: true };
  const surfaces = [
    ...(["connected", "expired", "error", "configured"] as const).map((state) =>
      render(<BankRow row={row({ state, sends: feed({ gaps: [{ field: "description", missing: 1, of: 2, sentence: "a gap" }] }) })} canConnect fallbackCountry="" />)),
    render(<ConnectBankPanel application={app()} connect={ready} residence="DE" />),
    render(<ConnectBankPanel application={app({ state: "connected" })} connect={{ ...PLAIN, available: false }} residence="DE" />),
    render(<ConnectBankPanel application={app({ state: "connected" })} connect={ready} residence="DE" />),
    render(<BankPicker banks={banks} query="" selected="Alpha Bank" days="30" onQuery={() => {}} onSelect={() => {}} onDays={() => {}} onConnect={() => {}} pending={false} />),
    render(<BankResultNotice outcome="refused" message="Your bank did not give permission." />),
  ];
  for (const html of surfaces) {
    assert.doesNotMatch(html, VENDOR);
    assert.doesNotMatch(html, /enablebanking:/);
    assert.doesNotMatch(text(html), FORBIDDEN);
  }
});

test("THE SERVICES' SENTENCES THAT REACH THESE SURFACES NEVER NAME THE VENDOR", async () => {
  const { NO_ACCOUNTS_DETAIL } = await import("@/services/bank-connections");
  assert.doesNotMatch(NO_ACCOUNTS_DETAIL, VENDOR);
  assert.match(NO_ACCOUNTS_DETAIL, /bank application's console/);
});
