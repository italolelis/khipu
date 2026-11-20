import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { FORBIDDEN, mockNavigation, render, text } from "./render";
import type { SignInMethod, SignInMethods as Data } from "@/services/sign-in-methods";

/* ---------------------------------------------------------------------------
   "HOW YOU SIGN IN" IN EVERY STATE A PERSON MEETS IT (khipu-private#310): a full list, the last
   method, a method in use, a password, a list that could not be read, an instance
   with nothing to change, and the notice after Google. It was its own card,
   "Sign-in methods", and is now the first half of Sign-in & security
   (`account-page.test.tsx` covers the section around it).

   THE SERVER ACTIONS ARE STUBS and nothing here reaches Auth0 or a database; what
   a click does is `sign-in-methods.test.ts`. The states are props, so no click is
   needed.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("@/app/account/actions", {
  [EXPORTS_KEY]: {
    passkeyAdded: async () => ({ ok: true, message: "Passkey added." }),
    removeSignInMethod: async () => ({ ok: true, message: "Removed." }),
    requestPasswordReset: async () => ({ ok: true, message: "Sent." }),
    startGoogleLink: async () => ({ ok: true, url: "/auth/login" }),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mockNavigation("/account");
const { SignInMethods } = await import("@/components/account/SignInMethods");

const method = (over: Partial<SignInMethod>): SignInMethod => ({
  key: "k", kind: "passkey", label: "Passkey", detail: null, addedAt: null, lastUsedAt: null,
  syncs: null, provider: null, current: false, removable: true, whyNot: null, ...over,
});
const view = (data: Partial<Data>, notice: string | null = null) =>
  render(<SignInMethods data={{
    methods: [], readable: true, canEdit: true, canSetPassword: true,
    hasPassword: (data.methods ?? []).some((m) => m.key.startsWith("password:")), ...data,
  }} notice={notice} />);

const full = view({
  methods: [
    method({ key: "a", detail: "Ana's MacBook", addedAt: "2026-03-04T10:00:00.000Z" }),
    method({ key: "b", kind: "google", label: "Google", detail: "ana@gmail.example", current: true, removable: false, whyNot: "You are signed in with this right now. Sign in another way first." }),
    method({ key: "password:c", kind: "password", label: "Password", detail: "ana@example.test", removable: false, whyNot: "A password cannot be removed here. Add another way to sign in and stop using it." }),
    method({ key: "d", kind: "email-code", label: "Email codes", detail: "ana@example.test" }),
  ],
});

const lastOne = view({ methods: [method({ detail: "Only phone" })] });
const unreadable = view({ methods: [method({ kind: "password", label: "Password or passkeys", removable: false, whyNot: "We could not read these just now, so they cannot be changed here yet." })], readable: false, canEdit: false });
const noAuth = view({ canEdit: false });
const codesOnly = view({ methods: [method({ kind: "email-code", label: "Email codes" })], canSetPassword: false });
const afterGoogle = view({ methods: [method({})] }, "Google added. You can now sign in with it.");

const everyState = [full, lastOne, unreadable, noAuth, afterGoogle];

test("the list is headed 'How you sign in' and names each way in plain words", () => {
  const words = text(full);
  assert.match(words, /How you sign in/);
  assert.match(words, /Passkey/);
  assert.match(words, /Google/);
  assert.match(words, /Password/);
  assert.match(words, /Email codes/);
});

test("a passkey shows its device name and when it was added", () => {
  assert.match(text(full), /Ana's MacBook/);
  assert.match(full, /<time[^>]*dateTime="2026-03-04"/);
});

test("the method in use says so, and a method that cannot go says why instead of showing a dead button", () => {
  const words = text(full);
  assert.match(words, /in use now/);
  assert.match(words, /signed in with this right now/);
  /* The password cannot be removed, and instead of a reason it carries the thing
     that CAN be done to it: a reset, by email. */
  assert.match(words, /Password ana@example\.test Change by email/);
  assert.doesNotMatch(words, /A password cannot be removed here/);
  /* One remove button for the passkey and one for the email codes; none for Google or the password. */
  assert.equal((full.match(/aria-label="Remove /g) ?? []).length, 2);
  assert.match(full, /aria-label="Remove Passkey \(Ana&#x27;s MacBook\)"/);
});

test("the last method has no remove button and says to add another first", () => {
  assert.doesNotMatch(lastOne, /aria-label="Remove /);
  assert.match(text(lastOne), /only way in.*Add another first/i);
});

test("adding is always on offer when editing is possible, and a password is offered only to someone without one", () => {
  const words = text(full);
  assert.match(words, /Add a passkey on this device/);
  assert.match(words, /Add Google/);
  assert.doesNotMatch(words, /Add a password/, "this person already has one, and resets it from its row");
  assert.match(text(lastOne), /Add a password/);
  assert.doesNotMatch(full, /<button[^>]* disabled(=|>)/);
});

test("a passkey is titled by the app that holds it, with that app's icon in each theme (khipu-private#328)", () => {
  const light = "data:image/svg+xml;base64,TElHSFQ=", dark = "data:image/svg+xml;base64,REFSSw==";
  const literally = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /* Two methods, so the passkey is not the only way in and carries a remove button. */
  const html = view({ methods: [
    method({ key: "a", detail: "Pixel", provider: { name: "Google Password Manager", icon: { light, dark } } }),
    method({ key: "b", kind: "email-code", label: "Email codes", detail: "ana@example.test" }),
  ] });
  assert.match(text(html), /Google Password Manager Passkey · Pixel/, "the app is the title; the kind and the device are beneath it");
  assert.match(html, new RegExp(`<img[^>]*src="${literally(light)}"[^>]*class="[^"]*dark:hidden`));
  assert.match(html, new RegExp(`<img[^>]*src="${literally(dark)}"[^>]*class="[^"]*hidden dark:block`));
  assert.match(html, /<img[^>]*alt=""/, "decorative: the name is already in the text beside it");
  assert.match(html, /aria-label="Remove Passkey \(Google Password Manager, Pixel\)"/);
  assert.doesNotMatch(text(html), /aaguid/i);
});

test("an app the list does not know falls back to the device name and the plain passkey icon", () => {
  const html = view({ methods: [method({ detail: "Pixel" })] });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /lucide-fingerprint/);
  assert.match(text(html), /^How you sign in Passkey Pixel/, "an unknown app keeps the kind as the title");
  const noIcon = view({ methods: [method({ detail: "Laptop", provider: { name: "Passwall", icon: null } })] });
  assert.match(text(noIcon), /Passwall Passkey · Laptop/);
  assert.doesNotMatch(noIcon, /<img/);
  const same = view({ methods: [method({ detail: "Windows Hello", provider: { name: "Windows Hello", icon: null } })] });
  assert.match(text(same), /Windows Hello Passkey/);
  assert.equal((text(same).match(/Windows Hello/g) ?? []).length, 1, "a device named after its app is said once");
});

test("one icon serving both themes is drawn once, not twice", () => {
  const one = "data:image/svg+xml;base64,T05F";
  const html = view({ methods: [method({ detail: "Pixel", provider: { name: "Some app", icon: { light: one, dark: one } } })] });
  assert.equal((html.match(/<img/g) ?? []).length, 1);
  assert.doesNotMatch(html, /dark:hidden|dark:block/);
});

test("a passkey says whether it syncs and when it was last used, in FIDO's words, and nothing it was not told", () => {
  const synced = text(view({ methods: [method({ detail: "Phone", syncs: true, lastUsedAt: "2026-10-10T08:00:00.000Z", addedAt: "2026-01-01T00:00:00.000Z" })] }));
  assert.match(synced, /Phone · syncs across your devices · last used/);
  assert.doesNotMatch(synced, /added/, "last used is the fact that tells two passkeys apart");
  assert.match(text(view({ methods: [method({ detail: "Key", syncs: false })] })), /Key · this device only/);
  const silent = text(view({ methods: [method({ detail: "Old" })] }));
  assert.doesNotMatch(silent, /syncs|this device only|last used/);
  assert.doesNotMatch(synced, /\bsynced\b|device-bound/);
});

test("a list that could not be read says so, and every action is off", () => {
  assert.match(text(unreadable), /could not read your passkeys just now/);
  assert.match(unreadable, /<button[^>]* disabled(=|>)/);
  assert.doesNotMatch(unreadable, /aria-label="Remove /);
});

test("an instance with nothing to change says so and has an empty-list sentence", () => {
  assert.match(text(noAuth), /not available on this Khipu/);
  assert.match(text(noAuth), /No sign-in methods are listed for you yet/);
});

test("back from Google, the section says it worked", () => {
  assert.match(text(afterGoogle), /Google added\. You can now sign in with it\./);
  assert.match(afterGoogle, /role="status"/);
});

/* THE OWNER'S RULE: "Sign-in methods", never "identities", and no provider words. */
const JARGON = /\bidentit(y|ies)\b|\bsubject\b|\bauth0\b|authenticat|\bconnection\b|webauthn|\boauth\b|\bsub\b|google-oauth2|\btoken\b|\bMFA\b/i;

test("every state is in plain words: no 'identity', no provider vocabulary", () => {
  for (const html of everyState) assert.doesNotMatch(text(html), JARGON);
});

test("no NaN, undefined or placeholder reaches the screen in any state", () => {
  for (const html of everyState) assert.doesNotMatch(text(html), FORBIDDEN);
});

test("a Khipu with only emailed codes or Google is not offered a password, and is told why", () => {
  const words = text(codesOnly);
  assert.doesNotMatch(words, /Set or change my password/);
  assert.match(words, /no password option because you sign in with emailed codes or Google/);
});

/* THE FRONT-DOOR RULE, EXTENDED TO THIS SECTION (khipu-private#303 review): no "account" in the sign-in sense
   and no provider or protocol vocabulary, in any state a person meets it. */
test("every state is in plain words: no 'account', no provider vocabulary", () => {
  for (const html of [...everyState, codesOnly]) {
    assert.doesNotMatch(text(html), /\baccount\b|\bauth0\b|credential|authenticat|\btoken\b|webauthn|\bOAuth\b/i);
  }
});
