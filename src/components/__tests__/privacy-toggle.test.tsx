import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { attr, element, mockNavigation, render } from "@/views/__tests__/render";

/* ---------------------------------------------------------------------------
   The eye in the app bar: the one control for privacy mode (khipu-private#376).

   WHAT MARKUP CAN SAY, AND WHAT IT CANNOT. This renders the first paint: the
   button's name and `aria-pressed` for each state, and where it sits. That a
   click flips the blur, persists, and survives a reload is a claim about a
   browser, and `smoke.spec.ts` § "privacy toggle" makes it on the demo household.

   THERE USED TO BE A SECOND CONTROL, a checkbox in Settings → Preferences, and
   it had to share the frame's state to stop the two disagreeing after a click on
   the bar. It is gone: the eye is the control you reach for as a screen share
   starts, and one control cannot disagree with itself. The last test keeps it
   gone.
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
const { Frame } = await import("@/components/chrome/frame");
const { AppBar } = await import("@/components/chrome/app-bar");
const { AppPreferences } = await import("@/components/settings/AppPreferences");
const { DEFAULT_PREFERENCES } = await import("@/lib/preferences");

const draw = (privacy: boolean) => render(
  <Frame rail="auto" privacy={privacy} bar={<AppBar signedIn owner="Demo Owner" />}>
    <main />
  </Frame>,
);
const eye = (html: string) => element(html, 'aria-label="Privacy mode');
const buttonLabels = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]!);

test("PRIVACY OFF: the eye says off, and is not pressed", () => {
  const b = eye(draw(false));
  assert.ok(b, "no privacy button in the app bar");
  assert.equal(attr(b, "aria-label"), "Privacy mode is off");
  assert.equal(attr(b, "aria-pressed"), "false");
});

test("PRIVACY ON: the eye says on, and is pressed", () => {
  const b = eye(draw(true));
  assert.ok(b, "no privacy button in the app bar");
  assert.equal(attr(b, "aria-label"), "Privacy mode is on");
  assert.equal(attr(b, "aria-pressed"), "true");
});

test("THE ICON SHOWS THE STATE, NOT ONLY THE NAME", () => {
  const icon = (html: string) => /lucide-(eye-off|eye)\b/.exec(eye(html) ?? "")?.[1];
  assert.equal(icon(draw(false)), "eye");
  assert.equal(icon(draw(true)), "eye-off");
});

test("THE EYE SITS BESIDE THE THEME TOGGLE, inside the trailing cluster", () => {
  const html = draw(false);
  const cluster = element(html, 'data-slot="app-bar-actions"') ?? "";
  const labels = buttonLabels(cluster);
  const eyeAt = labels.indexOf("Privacy mode is off");
  const themeAt = labels.indexOf("Toggle theme");
  assert.ok(eyeAt >= 0 && themeAt >= 0, `cluster has ${labels.join(" | ")}`);
  assert.equal(Math.abs(eyeAt - themeAt), 1, "the eye is not next to the theme toggle");
});

test("SETTINGS → PREFERENCES OFFERS NO PRIVACY SWITCH: the eye is the one control", () => {
  const prefs = render(<AppPreferences currency="EUR" preferences={{ ...DEFAULT_PREFERENCES, privacyMode: true }} />);
  /* It read `role="switch"` as proof the page rendered; the AI switch was the last one
     and went with #180, so the proof is the page's own first row. */
  assert.match(prefs, /Opening tab/, "the preferences page did not render");
  assert.doesNotMatch(prefs, /Privacy mode/i, "the preferences page still offers privacy mode");
  const framed = render(
    <Frame rail="auto" privacy bar={<AppBar />}>
      <AppPreferences currency="EUR" preferences={DEFAULT_PREFERENCES} />
    </Frame>,
  );
  assert.equal((framed.match(/Privacy mode is (on|off)/g) ?? []).length / 2, 1,
    "not exactly one privacy control on the page"); // the eye carries it twice: aria-label and title
});
