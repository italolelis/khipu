import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { attr, element, FORBIDDEN, mockNavigation, render, slotText, text } from "./render";
import type { AccountOverview, Factor } from "@/services/account";
import { securityStatus } from "@/services/security-status";
import type { SignInMethod, SignInMethods } from "@/services/sign-in-methods";

/* ---------------------------------------------------------------------------
   THE ACCOUNT PAGE'S TWO SECTIONS, PROFILE AND SIGN-IN & SECURITY, IN EVERY
   STATE A PERSON MEETS THEM (docs/research/account-page-proposal.md, phase 1).

   THE SERVER ACTIONS ARE STUBS; the states are props, and the status line is
   computed by the real `securityStatus` so the sentence on screen is the one the
   page would print. What a click does is the Services' tests.

   AND NO PROVIDER, ANYWHERE. The owner's rule (2026-10-12): nobody using Khipu
   needs to know what holds their credentials. Every state below is searched for
   the words that would say it, including the operator-facing notices, which used
   to name the provider, its machine client and its permissions.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const ok = async () => ({ ok: true, message: "" });
mock.module("@/app/account/actions", {
  [EXPORTS_KEY]: {
    changeEmail: ok, changeName: ok, removeTwoFactor: ok, requestPasswordReset: ok,
    removeSignInMethod: ok, signOutEverywhere: ok,
    startTwoFactorEnrolment: async () => ({ ok: true, url: "/" }),
    startGoogleLink: async () => ({ ok: true, url: "/" }),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("@/app/account/devices/actions", {
  [EXPORTS_KEY]: { signOutDevice: ok },
} as unknown as Parameters<typeof mock.module>[1]);
mockNavigation("/account");
const { Profile } = await import("@/components/account/Profile");
const { ManagedProfile } = await import("@/components/account/ManagedProfile");
const { AccountSections } = await import("@/components/account/AccountSections");
const { Security } = await import("@/components/account/Security");
const { SignedInDevices } = await import("@/components/account/SignedInDevices");
const { SaidLine } = await import("@/components/account/Said");
const { REAUTH_DONE, REAUTH_DONE_MANAGED, SIGN_IN_AGAIN, reauthUrl } = await import("@/lib/auth/recent-sign-in");

const account = (over: Partial<AccountOverview> = {}): AccountOverview => ({
  factors: [], factorsReadable: true, email: "ana@example.test", name: "Ana",
  emailVerified: true, lastLogin: "2026-10-10T09:00:00.000Z",
  authEnabled: true, canEdit: true, canSetPassword: true, problem: null, ...over,
});
const method = (over: Partial<SignInMethod>): SignInMethod => ({
  key: "passkey:auth0|1:a", kind: "passkey", label: "Passkey", detail: "Phone", addedAt: null,
  lastUsedAt: null, syncs: null, provider: null, current: false, removable: true, whyNot: null, ...over,
});
const password = method({ key: "password:auth0|1", kind: "password", label: "Password", detail: "ana@example.test", removable: false, whyNot: "A password cannot be removed here." });
const passkey = method({});
const google = method({ key: "identity:google-oauth2|1", kind: "google", label: "Google", detail: "ana@gmail.example", current: true, removable: false });
const methods = (list: SignInMethod[], over: Partial<SignInMethods> = {}): SignInMethods => ({
  methods: list, readable: true, canEdit: true, canSetPassword: true,
  hasPassword: list.some((m) => m.key.startsWith("password:")), ...over,
});
const totp: Factor = { id: "t", type: "totp", name: null, createdAt: null, lastUsedAt: null };
const recovery: Factor = { id: "r", type: "recovery-code", name: null, createdAt: null, lastUsedAt: null };

function security(a: AccountOverview, m: SignInMethods): string {
  const status = securityStatus(m, a);
  return render(<Security account={a} methods={m} status={status} />);
}

/* Every state, named, so the sweeps at the bottom cannot miss one. */
const states = {
  profile: render(<Profile account={account()} />),
  profileReadOnly: render(<Profile account={account({ canEdit: false })} />),
  profileProblem: render(<Profile account={account({ canEdit: false, problem: "Khipu does not have permission to change your sign-in settings right now. Nothing was changed." })} />),
  profileNoSignIn: render(<Profile account={account({ authEnabled: false, canEdit: false })} />),
  covered: security(account({ factors: [totp, recovery] }), methods([password, passkey, google])),
  oneWay: security(account(), methods([password])),
  noSecondStep: security(account({ factors: [recovery] }), methods([password, passkey])),
  noPassword: security(account(), methods([passkey, google])),
  factorsUnread: security(account({ factorsReadable: false }), methods([password, passkey])),
  factorsUnreachable: security(account({ factorsReadable: false, canEdit: false }), methods([password, passkey], { canEdit: false })),
  methodsUnread: security(account(), methods([method({ key: "identity:auth0|1", kind: "password", label: "Password or passkeys", removable: false, whyNot: "We could not read these just now, so they cannot be changed here yet." })], { readable: false, canEdit: false, hasPassword: false })),
  oneSecondStep: security(account({ factors: [totp] }), methods([password, passkey])),
  twoSecondSteps: security(account({ factors: [totp, { ...totp, id: "k", type: "webauthn-roaming" }, recovery] }), methods([password, passkey])),
  guardian: security(account({ factors: [{ ...totp, id: "g", type: "guardian" }] }), methods([password, passkey])),
};
const all = Object.entries(states);
const secondStep = (html: string) => element(html, `data-slot="second-step"`);
const badge = (html: string) => /Second step\s*(on|not set up|unknown)/.exec(text(secondStep(html) ?? ""))?.[1] ?? null;

/* ---------------------------------- Profile ---------------------------------- */

test("Profile holds the name and the email, and says what the email is also for", () => {
  const words = text(states.profile);
  assert.match(words, /Profile/);
  assert.match(words, /Display name/);
  assert.match(words, /Email\s+confirmed/);
  assert.match(words, /Where your sign-in codes and reset links go/);
  assert.match(words, /Last signed in/);
  assert.match(states.profile, /<button[^>]* disabled=""[^>]*>Change</, "Change waits until the address is edited");
});

test("a Profile that cannot be edited says so in plain words, and folds the reason", () => {
  assert.match(text(states.profileReadOnly), /cannot be changed here right now/);
  assert.match(states.profileReadOnly, /data-slot="callout"/);
  assert.match(text(states.profileProblem), /cannot be changed here right now/);
});

test("without sign-in, Profile says there is nothing to change, and names no setting to fix it", () => {
  assert.match(text(states.profileNoSignIn), /no sign-in set up, so there is nothing to change here/);
  assert.doesNotMatch(text(states.profileNoSignIn), /sign-in codes/, "no codes exist to be sent anywhere");
});

test("Profile prints no badge per sign-in: those were the sign-in service's own connection names", () => {
  assert.doesNotMatch(states.profile, /data-slot="badge"[^>]*>[^<]*(Username|google-oauth2|email<)/);
});

/* --------------------------- Sign-in & security ---------------------------- */

test("the section opens with what the parts add up to, before any list", () => {
  assert.equal(slotText(states.covered, "security-status"), "Three ways in, and your password asks for a second step.");
  assert.equal(attr(element(states.covered, `data-slot="security-status"`)!, "data-tone"), "pos");
  assert.match(element(states.covered, `data-slot="security-status"`)!, /data-slot="callout"/,
    "the status is the Callout primitive, not a hand-made copy of it");
  assert.ok(states.covered.indexOf("security-status") < states.covered.indexOf("How you sign in"));
  assert.match(slotText(states.oneWay, "security-status") ?? "", /^Only one way in/);
  assert.match(slotText(states.noSecondStep, "security-status") ?? "", /no second step yet/);
  assert.match(slotText(states.methodsUnread, "security-status") ?? "", /could not read how you sign in/);
});

test("one section, not two cards: the password appears once, with its reset on its own row", () => {
  const words = text(states.covered);
  assert.match(words, /Sign-in & security/);
  assert.doesNotMatch(words, /Sign-in details|Sign-in methods/);
  assert.equal((words.match(/Change by email/g) ?? []).length, 1);
  assert.doesNotMatch(words, /Add a password|Set or change my password|Send a reset link/);
});

test("the second step is captioned with what it guards", () => {
  assert.match(text(secondStep(states.covered)!), /Asked after you sign in with your password/);
});

test("someone with no password is not offered a second step that never runs for them", () => {
  assert.equal(secondStep(states.noPassword), null);
  assert.match(slotText(states.noPassword, "security-status") ?? "", /none of them is a password/);
});

test("a second-step list that was read says on or not set up", () => {
  assert.equal(badge(states.covered), "on");
  assert.equal(badge(states.noSecondStep), "not set up");
});

test("a list that could not be read says unknown, never not set up, and says why (khipu-private#323)", () => {
  assert.equal(badge(states.factorsUnread), "unknown");
  assert.match(text(secondStep(states.factorsUnread)!), /could not read your second steps just now/);
  assert.equal(badge(states.factorsUnreachable), "unknown");
  assert.match(text(secondStep(states.factorsUnreachable)!), /cannot see which second steps you have/);
  assert.equal(badge(states.methodsUnread), "not set up", "an unread METHOD list still shows the factors it did read");
});

test("an unknown state does not tell someone to set up or add a second one it cannot count", () => {
  for (const html of [states.factorsUnread, states.factorsUnreachable]) {
    assert.doesNotMatch(text(secondStep(html)!), /Set up a second step|With only one/);
  }
});

test("the one warning about YOUR setup stays; the lecture on SMS does not come back", () => {
  assert.match(text(states.oneSecondStep), /With only one, a lost phone/);
  assert.match(text(states.covered), /With only one/, "a recovery code does not count as a second one");
  assert.doesNotMatch(text(states.twoSecondSteps), /With only one/);
  for (const [, html] of all) assert.doesNotMatch(text(html), /SMS|SIM swap/);
});

test("every list row is marked as a record, so the word budget counts the copy and not the reader's data", () => {
  const rows = (states.covered.match(/<li[^>]*>/g) ?? []);
  assert.ok(rows.length >= 5);
  for (const row of rows) assert.match(row, /data-record/);
});

test("Sign-in & security is a client component, because it hands Section a function", () => {
  /* As a server component it rendered here and failed in Next, for every signed-in
     reader: "Functions cannot be passed directly to Client Components". */
  const source = readFileSync("src/components/account/Security.tsx", "utf8");
  assert.match(source, /^"use client";/);
});

/* ----------------------------- signing in again ----------------------------- */

test("a change refused until the person signs in again carries the link that does it (khipu-private#327)", () => {
  const html = render(<SaidLine say={{ ok: false, text: SIGN_IN_AGAIN, reauth: true }} />);
  assert.match(html, /role="status"/);
  assert.match(text(html), /sign in again before changing this/i);
  const link = /<a[^>]*href="([^"]+)"[^>]*>Sign in again<\/a>/.exec(html);
  assert.ok(link, "a link, not just an instruction");
  assert.equal(link[1].replaceAll("&amp;", "&"), reauthUrl());
});

test("an ordinary refusal or a success has no sign-in link", () => {
  assert.doesNotMatch(render(<SaidLine say={{ ok: false, text: "That change was refused." }} />), /<a /);
  assert.doesNotMatch(render(<SaidLine say={{ ok: true, text: "Name updated." }} />), /<a /);
  assert.equal(render(<SaidLine say={null} />), "");
});

test("the return from signing in again says what the reader can now do, at the top of the page", () => {
  assert.doesNotMatch(text(states.profile), /You signed in again/, "only when the page says it is true");
  const back = render(<Profile account={account()} notice={REAUTH_DONE} />);
  assert.match(text(back), /You signed in again\. For the next 15 minutes you can change your email, how you sign in and your access tokens\./);
});

/* --------------------------------- sweeps ---------------------------------- */

const PROVIDER = /auth0|guardian|machine-to-machine|management api|\bm2m\b|read:|update:|AUTH0_|tenant|identit(y|ies)|webauthn|totp|connection/i;

test("NO STATE NAMES THE PROVIDER OR ITS MACHINERY: not in the copy, not in a label, not in a notice", () => {
  for (const [name, said] of [["sign in again", SIGN_IN_AGAIN], ["signed in again", REAUTH_DONE]] as const) {
    assert.equal(PROVIDER.exec(said), null, `${name} says "${PROVIDER.exec(said)?.[0]}"`);
  }
  for (const [name, html] of all) {
    const leak = PROVIDER.exec(text(html));
    assert.equal(leak, null, `${name} says "${leak?.[0]}"`);
  }
  assert.match(text(states.guardian), /Phone app/, "a push-app factor gets a plain name, not the product's");
});

test("no NaN, undefined or placeholder reaches the screen in any state", () => {
  for (const [name, html] of all) assert.doesNotMatch(text(html), FORBIDDEN, name);
});

/* UNDER OIDC THE PROVIDER OWNS THE EMAIL AND EVERY CREDENTIAL (ADR-0018), so the section says
   where to change them, in the house's read-only shape (a Callout), and offers no control that
   cannot work (khipu-private#394 user story 22). THE NAME STAYS KHIPU'S: the spec hides only the email change,
   the provider's name is read once at the first sign-in, and `changeName` writes the local row
   when there is no Auth0 subject. The email shown is the session's, the provider's current claim,
   because the local copy is never refreshed. The return from signing in again (khipu-private#327) is still
   said here, because under OIDC that trip is what precedes creating an access token. */
test("OIDC Profile: the name is editable, the email is the provider's and links to it, nothing else is a control", () => {
  const html = render(<ManagedProfile account={account({ canEdit: false, email: "stale@example.test" })}
    providerUrl="https://id.example" provider={{ email: "ana@example.test", emailVerified: false }} />);
  assert.match(text(html), /managed by your sign-in provider/i);
  assert.match(html, /href="https:\/\/id.example"/);
  assert.match(text(html), /ana@example.test/);
  assert.doesNotMatch(text(html), /stale@example.test/);
  assert.match(text(html), /not confirmed/);
  assert.doesNotMatch(text(html), /change your name/i);
  assert.equal(html.match(/<input/g)?.length, 1, "one input: the display name");
  assert.match(html, /autoComplete="name"|autocomplete="name"/);
  assert.deepEqual([...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]!)), ["Save"]);
  const nameInput = html.match(/<input[^>]*>/)?.[0] ?? "";
  // The attribute, not the `disabled:opacity-55` class every input carries.
  assert.doesNotMatch(nameInput, /\sdisabled(=|\s|\/?>)/, "the name is Khipu's to change even though canEdit is false");

  const back = render(<ManagedProfile account={account()} providerUrl="https://id.example"
    provider={{ email: "ana@example.test", emailVerified: true }} notice={REAUTH_DONE_MANAGED} />);
  assert.match(text(back), new RegExp(REAUTH_DONE_MANAGED));
  assert.match(text(back), /confirmed/);
});

/* THE PROVIDER DECIDES WHICH SECTIONS EXIST (ADR-0018, khipu-private#394 story 22). Under OIDC the provider's
   own screens replace Khipu's, so there is no Sign-in & security at all; under Auth0 it is there;
   with no sign-in, Profile alone says there is nothing to change. Each mode is rendered here
   because the page that chooses cannot be (`account/page.tsx` § a page rather than a view). */
test("the sign-in sections follow the configured provider", () => {
  const a = account({ factors: [totp, recovery] });
  const m = methods([password, passkey, google]);
  const draw = (signIn: Parameters<typeof AccountSections>[0]["signIn"], over = a, signedInAgain = false) => render(
    <AccountSections signIn={signIn} account={over} methods={m} status={securityStatus(m, over)} notice={null} signedInAgain={signedInAgain} devices={[]} />);

  const oidc = draw({ mode: "oidc", home: "https://id.example/", profile: { email: "ana@example.test", emailVerified: true } });
  assert.match(text(oidc), /managed by your sign-in provider/i);
  assert.doesNotMatch(text(oidc), /sign-in & security|second step|add a passkey|set a password/i);
  assert.deepEqual([...oidc.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]!)),
    ["Save", "Sign out everywhere"], "two controls: the name's Save, and ending every session (ADR-0040)");
  assert.match(text(oidc), /signed-in devices/i);

  const auth0 = draw({ mode: "auth0" });
  assert.match(text(auth0), /sign-in & security/i);
  assert.doesNotMatch(text(auth0), /managed by your sign-in provider/i);

  /* Back from signing in again, each mode says only what the recent sign-in now allows HERE:
     under OIDC that is access tokens alone, since email and sign-in methods are the provider's. */
  const oidcBack = text(draw({ mode: "oidc", home: "https://id.example/", profile: { email: "ana@example.test", emailVerified: true } }, a, true));
  assert.match(oidcBack, new RegExp(REAUTH_DONE_MANAGED));
  assert.ok(!oidcBack.includes(REAUTH_DONE), "the Auth0 sentence promises email and sign-in changes");
  assert.match(text(draw({ mode: "auth0" }, a, true)), new RegExp(REAUTH_DONE));

  const none = draw({ mode: "single-user" }, account({ authEnabled: false, canEdit: false }));
  assert.match(text(none), /no sign-in set up/i);
  for (const page of [auth0, none]) assert.match(text(page), /signed-in devices/i, "every mode lists devices (ADR-0045)");
  assert.doesNotMatch(text(none), /sign-in & security/i);
});

/* SIGN OUT EVERYWHERE (ADR-0040) is offered wherever someone signs in, and says before it is
   pressed that it reaches other devices and the tokens too; with no sign-in there is no session
   to end, so it is not drawn. */
test("sign out everywhere is offered wherever someone signs in, and says what it ends before it is pressed", () => {
  const a = account({ factors: [totp, recovery] });
  const m = methods([password, passkey, google]);
  const draw = (signIn: Parameters<typeof AccountSections>[0]["signIn"], over = a) => text(render(
    <AccountSections signIn={signIn} account={over} methods={m} status={securityStatus(m, over)} notice={null} signedInAgain={false} devices={[]} />));
  for (const signIn of [{ mode: "auth0" as const }, { mode: "oidc" as const, home: "https://id.example/", profile: { email: "ana@example.test", emailVerified: true } }]) {
    const page = draw(signIn);
    assert.match(page, /sign out everywhere/i, signIn.mode);
    assert.match(page, /every device, this one too/i, signIn.mode);
    assert.match(page, /every access token/i, signIn.mode);
  }
  assert.doesNotMatch(draw({ mode: "single-user" }, account({ authEnabled: false, canEdit: false })), /sign out everywhere/i);
});

test("SIGNED-IN DEVICES names each device, when it signed in and was last used, with Sign out on each", () => {
  const at = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;
  const html = render(<SignedInDevices devices={[
    { id: "a", deviceName: "Ana's phone", signedInAt: at("2026-10-01"), lastUsedAt: at("2026-10-09") },
    { id: "b", deviceName: "Tablet", signedInAt: at("2026-09-02"), lastUsedAt: at("2026-09-02") },
  ]} />);
  assert.match(html, /datetime="2026-10-01"/i);
  assert.match(html, /datetime="2026-10-09"/i);
  assert.match(text(html), /Ana(&#x27;|')s phone.*Signed in.*last used/);
  assert.equal(html.match(/data-record/g)?.length, 2, "a device is a record, not prose");
  for (const name of ["phone", "Tablet"]) assert.match(html, new RegExp(`aria-label="Sign out [^"]*${name}"`));
  assert.match(text(render(<SignedInDevices devices={[]} />)), /No device is signed in with the Khipu app\./);
});
