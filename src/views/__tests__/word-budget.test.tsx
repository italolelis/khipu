import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mockNavigation, render, text } from "./render";
import type { CodeClient } from "@/lib/auth/passwordless-flow";

mockNavigation("/login");
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("@/app/account/actions", {
  [EXPORTS_KEY]: {
    passkeyAdded: async () => ({ ok: true, message: "" }), removeSignInMethod: async () => ({ ok: true, message: "" }),
    requestPasswordReset: async () => ({ ok: true, message: "" }), startGoogleLink: async () => ({ ok: true, url: "/" }),
    changeEmail: async () => ({ ok: true, message: "" }), changeName: async () => ({ ok: true, message: "" }),
    removeTwoFactor: async () => ({ ok: true, message: "" }), startTwoFactorEnrolment: async () => ({ ok: true, url: "/" }),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("@/app/profile/actions", {
  [EXPORTS_KEY]: { completeFirstRunAction: async () => ({ ok: true }) },
} as unknown as Parameters<typeof mock.module>[1]);
const { SignIn } = await import("@/views/SignIn");
const { CheckInbox } = await import("@/views/CheckInbox");
const { FirstRun } = await import("@/views/FirstRun");
const { Privacy } = await import("@/views/Privacy");
const { Profile } = await import("@/components/account/Profile");
const { ManagedProfile } = await import("@/components/account/ManagedProfile");
const { ProviderSignIn } = await import("@/views/ProviderSignIn");
const { Security } = await import("@/components/account/Security");
const { securityStatus } = await import("@/services/security-status");
const { handoffs } = await import("@/lib/auth/handoff");

const stub: CodeClient = { start: async () => {}, verify: async () => {} };
const sign = (mode: "login" | "signup", initial?: Parameters<typeof SignIn>[0]["initial"]) =>
  render(<SignIn mode={mode} links={handoffs(mode, "/")} initial={initial} client={stub} />);
const words = (html: string) => text(html).split(/\s+/).filter(Boolean).length;

/* ---------------------------------------------------------------------------
   THE 160-WORD ABOVE-THE-FOLD BUDGET (AGENTS.md), for the routes the browser loop cannot
   reach (khipu-private#303 review). /login and /signup redirect away in the preview the Playwright
   server runs under (no Auth0, so no sign-in page), and the first-run step is drawn only
   for a person with no saved profile. So these are counted here, on the rendered view.

   A WHOLE VIEW IS AN UPPER BOUND, NOT THE MEASUREMENT: the fold is a viewport, the
   count below is everything the view draws, and the frame's rail and app bar (which
   the browser count leaves out too) are absent from a view render. A view that passes
   as a whole passes above the fold; one that fails needs the browser. `/account`
   is measured by the smoke loop (it is in `PAGES`), and `/privacy` by its own smoke test.
--------------------------------------------------------------------------- */

const BUDGET = 159;

test("every state of /login and /signup is under the budget as a whole", () => {
  const states = [
    ["login", sign("login")], ["signup", sign("signup")],
    ["login code", sign("login", { step: "code", email: "ana@example.com" })],
    ["signup code resent", sign("signup", { step: "code", email: "ana@example.com", resent: true })],
    ["login wrong code", sign("login", { step: "code", email: "ana@example.com", problem: "wrong" })],
    ["login passkey button", sign("login", { capability: "button" })],
    ["signup offer", sign("signup", { step: "offer" })],
    ["check inbox", render(<CheckInbox email="ana@example.com" />)],
    ["confirm at provider", render(<CheckInbox email="ana@example.com" confirm={{ by: "provider", url: "https://id.example" }} />)],
    ["login under OIDC", render(<ProviderSignIn returnTo="/" />)],
  ] as const;
  console.log("word counts:", states.map(([name, html]) => `${name}=${words(html)}`).join(", "));
  for (const [name, html] of states) assert.ok(words(html) <= BUDGET, `${name} has ${words(html)} words`);
});

test("first run is under the budget as a whole", () => {
  const n = words(render(<FirstRun currencies={[{ code: "EUR", name: "Euro" }]} countries={[{ code: "XX", name: "Somewhere else" }]} />));
  console.log("first run:", n);
  assert.ok(n <= BUDGET, `first run has ${n} words`);
});

test("the account page's Profile and Sign-in & security, fullest, are under the budget", () => {
  /* The browser loop measures /account only in the preview, which runs without
     sign-in and so never draws Sign-in & security. This is the signed-in page, its
     two sections in their fullest state, counted the way the loop counts: list
     rows are records (`data-record`), the reader's own data, and do not count. */
  const m = (key: string, kind: "passkey" | "google" | "password" | "email-code") => ({
    key, kind, label: kind, detail: "ana@example.test", addedAt: null, lastUsedAt: "2026-10-10T00:00:00.000Z",
    syncs: kind === "passkey" ? true : null, provider: null, current: false, removable: true, whyNot: null,
  });
  const data = {
    methods: [m("a", "passkey"), m("b", "google"), m("password:c", "password"), m("d", "email-code")],
    readable: true, canEdit: true, canSetPassword: true, hasPassword: true,
  };
  const factor = (id: string, type: string) => ({ id, type, name: null, createdAt: null, lastUsedAt: null });
  const account = {
    factors: [factor("t", "totp"), factor("r", "recovery-code")], factorsReadable: true,
    email: "ana@example.test", name: "Ana", emailVerified: true, lastLogin: "2026-10-10T00:00:00.000Z",
    authEnabled: true, canEdit: true, canSetPassword: true, problem: null,
  };
  const status = securityStatus(data, account);
  const page = render(<><Profile account={account} /><Security account={account} methods={data} status={status} /></>);
  const n = words(page.replace(/<li[^>]*data-record[^>]*>[\s\S]*?<\/li>/g, ""));
  console.log("account page, signed in, prose:", n);
  assert.ok(n <= BUDGET, `the two sections have ${n} words of prose`);

  /* Under OIDC the provider replaces Sign-in & security (ADR-0018): Profile is the whole of it. */
  const managed = words(render(<ManagedProfile account={account} providerUrl="https://id.example"
    provider={{ email: "ana@example.test", emailVerified: true }} />));
  console.log("account page under OIDC, Profile:", managed);
  assert.ok(managed <= BUDGET, `the OIDC Profile has ${managed} words`);
});

test("privacy: the whole page is reported", () => {
  console.log("privacy total:", words(render(<Privacy signIn={{ mode: "auth0" }} />)));
});
