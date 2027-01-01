import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";

/* ---------------------------------------------------------------------------
   "Hide amounts" in the account menu: the one control for privacy mode (khipu-private#376,
   ADR-0048, which moved it from an eye in the top bar).

   WHAT MARKUP CAN SAY, AND WHAT IT CANNOT. This renders the menu's rows from the state
   the frame shares: the name, `aria-checked` and the word beside it. That a click flips
   the blur, persists, and survives a reload is a claim about a browser, and
   `smoke.spec.ts` § "privacy toggle" makes it on the demo household.

   THERE USED TO BE A SECOND CONTROL, a checkbox in Settings → Preferences, and it had to
   share the frame's state to stop the two disagreeing. It is gone: one control cannot
   disagree with itself. The last test keeps it gone.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const stub = (exports: Record<string, unknown>) =>
  ({ [EXPORTS_KEY]: exports }) as unknown as Parameters<typeof mock.module>[1];
mock.module("@/app/profile/actions", stub({
  setRailState: async () => ({ ok: true }),
  setPrivacyMode: async () => ({ ok: true }),
  saveProfileAction: async () => ({ ok: true, message: "" }),
  savePreferenceAction: async () => ({ ok: true }),
  saveCurrencyAction: async () => ({ ok: true }),
}));
mock.module("@/app/sources/actions", stub({ startSyncAll: async () => ({ message: "" }) }));
mock.module("@/app/jobs/actions", stub({ dismissJobs: async () => ({}) }));
mockNavigation("/");
const { AccountMenuItems } = await import("@/components/chrome/account-menu");
const { AppPreferences } = await import("@/components/settings/AppPreferences");
const { DEFAULT_PREFERENCES } = await import("@/lib/preferences");
const { PrivacyControlContext } = await import("@/lib/privacy-control");
const { ThemeContext } = await import("@/lib/use-theme");

const draw = (on: boolean, theme: "light" | "dark" = "light") => render(
  <ThemeContext.Provider value={{ theme, toggle: () => {} }}>
    <PrivacyControlContext.Provider value={{ on, set: () => {} }}>
      <AccountMenuItems owner="Demo Owner" signedIn />
    </PrivacyControlContext.Provider>
  </ThemeContext.Provider>,
);
const rows = (html: string) =>
  [...html.matchAll(/<button[^>]*role="menuitemcheckbox"[^>]*aria-checked="(true|false)"[^>]*>(.*?)<\/button>/g)]
    .map((m) => ({ checked: m[1] === "true", words: m[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }));

test("PRIVACY OFF: the row says off, and is not checked", () => {
  assert.deepEqual(rows(draw(false))[0], { checked: false, words: "Hide amounts Off" });
});

test("PRIVACY ON: the row says on, and is checked", () => {
  assert.deepEqual(rows(draw(true))[0], { checked: true, words: "Hide amounts On" });
});

test("THE THEME IS THE ROW BESIDE IT, and each reads its own state", () => {
  assert.deepEqual(rows(draw(false, "dark")).map((r) => r.words), ["Hide amounts Off", "Dark theme On"]);
  assert.deepEqual(rows(draw(true, "light")).map((r) => r.words), ["Hide amounts On", "Dark theme Off"]);
});

test("SETTINGS → PREFERENCES OFFERS NO PRIVACY SWITCH: the menu is the one control", () => {
  const prefs = render(<AppPreferences currency="EUR" preferences={{ ...DEFAULT_PREFERENCES, privacyMode: true }} />);
  /* It read `role="switch"` as proof the page rendered; the AI switch was the last one
     and went with #180, so the proof is the page's own first row. */
  assert.match(prefs, /Opening tab/, "the preferences page did not render");
  assert.doesNotMatch(prefs, /Privacy mode|Hide amounts/i, "the preferences page still offers privacy mode");
});
