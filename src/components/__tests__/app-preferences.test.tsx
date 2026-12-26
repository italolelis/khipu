import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";

/* ---------------------------------------------------------------------------
   Settings → Preferences: rows that save as they change.

   WHAT THE MARKUP CAN SAY. Every control has a name a screen reader announces,
   the on/off settings are switches (and say which state they are in), and the
   two settings that left this page stay gone: privacy mode (the eye's) and
   compact numbers (no formatter reads it yet, ROADMAP § 4). That a change is
   written and survives a reload is a claim about a browser; `smoke.spec.ts`
   makes it through the date format, which every date sweep depends on.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const stub = (exports: Record<string, unknown>) =>
  ({ [EXPORTS_KEY]: exports }) as unknown as Parameters<typeof mock.module>[1];
mock.module("@/app/profile/actions", stub({
  savePreferenceAction: async () => ({ ok: true }),
  saveCurrencyAction: async () => ({ ok: true }),
}));
mockNavigation("/settings");
const { AppPreferences } = await import("@/components/settings/AppPreferences");
const { DEFAULT_PREFERENCES } = await import("@/lib/preferences");

const draw = (over: Partial<typeof DEFAULT_PREFERENCES> = {}) =>
  render(<AppPreferences currency="EUR" preferences={{ ...DEFAULT_PREFERENCES, ...over }} />);

/** Every element carrying `aria-labelledby`, with the text of the element it points at. */
const named = (html: string) => [...html.matchAll(/<(select|button)[^>]*aria-labelledby="([^"]+)"[^>]*>/g)]
  .map(([tag, kind, id]) => ({
    kind, tag,
    name: new RegExp(`id="${id!.replace(/[:]/g, "\\$&")}"[^>]*>([^<]+)<`).exec(html)?.[1],
  }));

test("EVERY CONTROL HAS A NAME, taken from its row's title", () => {
  const controls = named(draw());
  assert.deepEqual(controls.map((c) => c.name),
    ["Opening tab", "Date format", "Reporting currency"]);
});

test("NO AI SWITCH: Khipu calls no model (#180), so there is nothing to switch off", () => {
  const html = draw();
  assert.doesNotMatch(html, /AI analysis|role="switch"/, "a switch that controls nothing is a promise the app cannot keep");
  assert.doesNotMatch(html, /type="checkbox"/, "a checkbox promises a submit this page no longer has");
});

test("NO SAVE BUTTON: changes apply as they are made, and the page says so", () => {
  const html = draw();
  assert.doesNotMatch(html, /Save preferences/);
  assert.match(html, /role="status"[^>]*>Changes apply as you make them\./);
});

test("PRIVACY MODE AND COMPACT NUMBERS ARE NOT OFFERED HERE", () => {
  const html = draw({ privacyMode: true, compactNumbers: true });
  assert.doesNotMatch(html, /Privacy mode/i, "privacy mode is the eye's (khipu-private#376)");
  assert.doesNotMatch(html, /Compact numbers/i, "compact numbers does nothing yet (ROADMAP § 4)");
});

test("REPORTING CURRENCY IS OFFERED HERE, SELECTED, WITH THE RE-EXPRESSION NOTE BESIDE IT", () => {
  const html = render(<AppPreferences currency="USD" preferences={DEFAULT_PREFERENCES} />);
  assert.match(html, /<option value="USD" selected=""/);
  assert.match(html, /every figure/i, "the note that every figure is re-expressed");
});

test("ONLY THE ISO DATE FORMAT IS EXEMPT FROM THE DATE SWEEP", () => {
  /* `data-format-example` makes smoke.spec.ts's date sweep skip an option. It is
     for "Year first", whose example IS an ISO date; on any other option it would
     hide a raw date that escaped the reader's format. */
  const options = [...draw().matchAll(/<option[^>]*value="([^"]+)"([^>]*)>/g)]
    .filter(([, , rest]) => /data-format-example/.test(rest!))
    .map(([, value]) => value);
  assert.deepEqual(options, ["iso"]);
});
