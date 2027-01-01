import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { desiredTenant, PASSKEY_GRANT, PASSWORDLESS_OTP_GRANT, readThemeTokens, SECOND_FACTOR_ACTION_NAME } from "../desired";
import { applyPlan, assertOwnedRequest, createManagement, readTenant, resolveToken, type FetchLike } from "../api";
import { describePlan, OutsideSliceError, planNotes, planTenant } from "../plan";
import type { DesiredTenant, TenantState } from "../types";

/* ---------------------------------------------------------------------------
   THE TENANT SCRIPT, AT ITS TWO SEAMS. khipu-private#305, ADR-0014, spec seam 4.

   `planTenant` is pure, so it is driven with values: a RECORDED slice of the
   real tenant (fixtures/current-tenant.json, ids replaced by placeholders, read
   with the owner's CLI, nothing secret in it) and states built from the
   declaration. The executor is driven through a STUBBED fetch that records the
   requests it would have sent. NO TEST HERE CALLS AUTH0: the only `fetch` in this
   file is the stub, and the stub throws on a path it was not told about.
--------------------------------------------------------------------------- */

const css = readFileSync(new URL("../../../../app/globals.css", import.meta.url), "utf8");
const WEB = "web_client_id";
const M2M = "m2m_client_id";
const ORIGIN = "https://khipu.example.com";
const BASE_ENV = { APP_BASE_URL: ORIGIN, AUTH0_CUSTOM_DOMAIN: "login.khipu.example.com", AUTH0_RELYING_PARTY_ID: "khipu.example.com" };
const desired: DesiredTenant = desiredTenant(
  { ...BASE_ENV, AUTH0_WEB_CLIENT_IDS: WEB, AUTH0_M2M_CLIENT_ID: M2M },
  readThemeTokens(css),
);

type Recorded = Record<string, { status: number; body: unknown }>;
const fixture: Recorded = JSON.parse(
  readFileSync(new URL("./fixtures/current-tenant.json", import.meta.url), "utf8"),
);

/** The GET answers the recording holds, as a Management client. Anything else throws. */
function fixtureApi(overrides: Recorded = {}) {
  const served = { ...fixture, ...overrides };
  return {
    async request(method: string, path: string) {
      assert.equal(method, "GET", "reading must never write");
      const hit = served[path] ?? served[path.replace(/\?fields=.*$/, "")];
      if (!hit) throw new Error(`the fixture has no answer for GET ${path}`);
      return hit;
    },
  };
}

/** The tenant as it would be once the declaration is applied. */
function settled(): TenantState {
  const code = desired.action.code;
  return {
    friendlyName: desired.friendlyName,
    emailConnection: { id: "con_email", enabledClients: [WEB], options: { ...structuredClone(desired.emailConnection.options), mine: true } },
    emailProvider: undefined,
    emailTemplates: {},
    clients: {
      [WEB]: { grantTypes: ["authorization_code", "refresh_token", PASSKEY_GRANT, PASSWORDLESS_OTP_GRANT], webOrigins: [ORIGIN], allowedOrigins: [ORIGIN] },
      [M2M]: { grantTypes: ["client_credentials"], webOrigins: [], allowedOrigins: [] },
    },
    customDomains: [{ id: "cd_1", domain: "login.khipu.example.com", status: "ready", relyingPartyId: "khipu.example.com" }],
    databaseConnection: { id: "con_db", name: "Username-Password-Authentication", options: { passwordPolicy: "good", authentication_methods: { passkey: { enabled: true }, password: { enabled: true } } } },
    botDetection: { ...desired.botDetection },
    breachedPassword: { enabled: true },
    mfaPolicies: [],
    action: { id: "act_1", code, deployed: true },
    postLoginBindings: [{ actionId: "act_1", displayName: desired.action.bindingName }],
    // Extra fields the tenant carries that we do not own: they must not show as a difference.
    theme: { themeId: "theme-id", body: { ...structuredClone(desired.theme), identifiers: { login_display: "unified" } } },
    customText: structuredClone(desired.customText),
  };
}

const kinds = (s: TenantState) => planTenant(s, desired).map((c) => c.kind);

/* ------------------------------ the tokens ------------------------------- */

test("the theme is built from the app's own tokens: Khipu's indigo and its dark step", () => {
  const t = readThemeTokens(css);
  assert.equal(t.brand, "#4448cf");
  assert.equal(t.brandDark, "#5f64ee");
  const colors = desired.theme.colors as Record<string, string>;
  assert.equal(colors.base_focus_color, "#4448cf");
  assert.equal(colors.widget_background, t.card);
});

test("the declaration names the web apps from the environment and refuses to guess", () => {
  assert.deepEqual(desired.webClientIds, [WEB]);
  assert.throws(() => desiredTenant({}, readThemeTokens(css)), /AUTH0_WEB_CLIENT_IDS/);
  // No domain of anyone's is a fallback: a missing one names itself.
  assert.throws(() => desiredTenant({ AUTH0_WEB_CLIENT_IDS: WEB }, readThemeTokens(css)), /APP_BASE_URL/);
  assert.throws(() => desiredTenant({ AUTH0_WEB_CLIENT_IDS: WEB, APP_BASE_URL: ORIGIN }, readThemeTokens(css)), /AUTH0_CUSTOM_DOMAIN/);
  // Not derived from the app's host: `app.example.com` would not cover `login.example.com`.
  assert.throws(
    () => desiredTenant({ AUTH0_WEB_CLIENT_IDS: WEB, APP_BASE_URL: ORIGIN, AUTH0_CUSTOM_DOMAIN: "login.khipu.example.com" }, readThemeTokens(css)),
    /AUTH0_RELYING_PARTY_ID/,
  );
  assert.throws(
    () => desiredTenant({ ...BASE_ENV, AUTH0_WEB_CLIENT_IDS: WEB, RESEND_API_KEY: "k" }, readThemeTokens(css)),
    /AUTH0_EMAIL_FROM/,
  );
});

/* ------------------------- planTenant, on the record ---------------------- */

test("against the recorded tenant, the plan is exactly what is missing, in a safe order", async () => {
  const current = await readTenant(fixtureApi(), desired);
  assert.equal(current.friendlyName, undefined);
  assert.equal(current.emailConnection, undefined);
  assert.deepEqual(current.mfaPolicies, ["all-applications"]);

  const plan = planTenant(current, desired);
  assert.deepEqual(
    plan.map((c) => (c.kind === "action" || c.kind === "connection" ? `${c.kind}:${c.op}` : c.kind)),
    [
      "tenant",
      // The passkey grant and Khipu's origin on the web app, the relying party on the
      // custom domain (which EXISTS: there is no create step), then passkeys on the database login.
      "client", "client", "client", "custom-domain", "database-connection",
      "connection:create", "bot-detection", "breached-password",
      "action:create", "action:deploy", "bindings",
      // The policy relaxes only AFTER the Action that replaces it is in place.
      "mfa-policy",
      "theme", "custom-text", "custom-text",
    ],
  );
  // The recorded tenant carries neither the passkey grant nor Khipu's origin: three client steps (see the passkey tests).
  const bot = plan.find((c) => c.kind === "bot-detection");
  assert.deepEqual(bot?.kind === "bot-detection" && bot.patch, {
    challenge_password_policy: "when_risky",
    challenge_passwordless_policy: "when_risky",
  });
  const theme = plan.find((c) => c.kind === "theme");
  assert.ok(theme?.kind === "theme" && theme.fields.includes("colors.base_focus_color"));
  // The recorded theme already carried the layout, so only what differs is listed. The
  // corner radius does differ: it is the app's own token, which ADR-0048 changed.
  assert.ok(theme?.kind === "theme" && theme.fields.includes("borders.widget_corner_radius"));
  assert.ok(theme?.kind === "theme" && !theme.fields.includes("borders.show_widget_shadow"));
});

test("a dry run prints one readable line per change", async () => {
  const lines = describePlan(planTenant(await readTenant(fixtureApi(), desired), desired));
  assert.ok(lines.some((l) => /friendly_name\s+\(unset\) -> "Khipu"/.test(l)));
  assert.ok(lines.some((l) => /mfa policy\s+\["all-applications"\] -> \[\]/.test(l)));
  assert.ok(lines.some((l) => /paid plan/.test(l)));
});

/* --------------------------- planTenant, per field ------------------------ */

test("a tenant that already matches needs nothing", () => {
  assert.deepEqual(planTenant(settled(), desired), []);
});

test("each field is its own change, and only that field", () => {
  const s = settled();
  assert.deepEqual(kinds({ ...s, friendlyName: "Old" }), ["tenant"]);
  assert.deepEqual(kinds({ ...s, botDetection: { ...s.botDetection, challengePasswordPolicy: "never" } }), ["bot-detection"]);
  assert.deepEqual(kinds({ ...s, breachedPassword: { enabled: false } }), ["breached-password"]);
  assert.deepEqual(kinds({ ...s, mfaPolicies: ["all-applications"] }), ["mfa-policy"]);
  assert.deepEqual(kinds({ ...s, emailConnection: { id: "con_email", enabledClients: [], options: s.emailConnection!.options } }), ["connection"]);
  assert.deepEqual(kinds({ ...s, emailConnection: undefined }), ["connection"]);
});

test("grants are added, never replaced", () => {
  const s = settled();
  const plan = planTenant({ ...s, clients: { ...s.clients, [WEB]: { grantTypes: ["authorization_code", "implicit"], webOrigins: [ORIGIN], allowedOrigins: [ORIGIN] } } }, desired);
  const grant = plan[0];
  assert.ok(grant?.kind === "client");
  assert.deepEqual(grant.to, ["authorization_code", "implicit", "refresh_token", PASSKEY_GRANT, PASSWORDLESS_OTP_GRANT]);
  const m2m = planTenant({ ...s, clients: { ...s.clients, [M2M]: { grantTypes: [], webOrigins: [], allowedOrigins: [] } } }, desired)[0];
  assert.ok(m2m?.kind === "client" && m2m.to.join() === "client_credentials");
});

test("THE EMAIL CODE NEEDS ITS GRANT (khipu-private#326): a web app with the three grants it had plans exactly this one", () => {
  /* Found in production: Auth0 sent the code and refused every exchange of it —
     "Grant type 'http://auth0.com/oauth/grant-type/passwordless/otp' not allowed
     for the client" — because no declaration ever asked for the grant, so an
     apply reported nothing to do while the sign-in form could not work. */
  const s = settled();
  const before = ["authorization_code", "refresh_token", PASSKEY_GRANT];
  const plan = planTenant({ ...s, clients: { ...s.clients, [WEB]: { ...s.clients[WEB]!, grantTypes: before } } }, desired);
  assert.equal(plan.length, 1);
  const grant = plan[0];
  assert.ok(grant?.kind === "client" && grant.field === "grant_types");
  assert.deepEqual(grant.from, before);
  assert.deepEqual(grant.to, [...before, PASSWORDLESS_OTP_GRANT]);
  assert.equal(PASSWORDLESS_OTP_GRANT, "http://auth0.com/oauth/grant-type/passwordless/otp", "Auth0's own spelling");
  /* And with it present, nothing to do. */
  assert.deepEqual(planTenant(s, desired), []);
});

test("the Action is updated and redeployed when its code drifts, and bound when it is not", () => {
  const s = settled();
  const drift = planTenant({ ...s, action: { ...s.action!, code: "// edited by hand" } }, desired);
  assert.deepEqual(drift.map((c) => c.kind + (c.kind === "action" ? `:${c.op}` : "")), ["action:update", "action:deploy"]);
  const undeployed = planTenant({ ...s, action: { ...s.action!, deployed: false } }, desired);
  assert.deepEqual(undeployed.map((c) => c.kind), ["action"]);
  const unbound = planTenant({ ...s, postLoginBindings: [] }, desired);
  assert.deepEqual(unbound.map((c) => c.kind), ["bindings"]);
});

test("a binding write keeps whatever else is bound to post-login", () => {
  const s = settled();
  const other = { actionId: "act_other", displayName: "Somebody else's" };
  const plan = planTenant({ ...s, postLoginBindings: [other] }, desired);
  const b = plan[0];
  assert.ok(b?.kind === "bindings");
  assert.deepEqual(b.bindings.map((x) => x.displayName), ["Somebody else's", desired.action.bindingName]);
});

test("custom text keeps the keys on a screen that we do not declare", () => {
  const s = settled();
  s.customText["login/en"] = { login: { title: "Hello", footerText: "kept" } };
  const plan = planTenant(s, desired);
  const c = plan[0];
  assert.ok(c?.kind === "custom-text" && c.prompt === "login");
  assert.equal(c.body.login!.footerText, "kept");
  assert.equal(c.body.login!.title, "Welcome back");
});

test("theme: a field we do not own in the tenant is not a difference", () => {
  assert.deepEqual(planTenant(settled(), desired), []);
  const s = settled();
  (s.theme!.body.colors as Record<string, string>).primary_button = "#ff0000";
  const t = planTenant(s, desired)[0];
  assert.ok(t?.kind === "theme" && t.fields.join() === "colors.primary_button");
});

/* ---------------------------- refusing the outside ------------------------ */

test("a declaration that reaches outside the slice is refused", () => {
  const withKey = (patch: Record<string, unknown>) => ({ ...desired, ...patch }) as DesiredTenant;
  assert.throws(() => planTenant(settled(), withKey({ flags: { enable_sso: false } })), OutsideSliceError);
  assert.throws(
    () => planTenant(settled(), withKey({ botDetection: { ...desired.botDetection, allowlist: ["1.2.3.4"] } })),
    /botDetection\.allowlist/,
  );
  assert.throws(
    () => planTenant(settled(), withKey({ theme: { ...desired.theme, identifiers: {} } })),
    /theme\.identifiers/,
  );
  assert.throws(
    () => planTenant(settled(), withKey({ customText: { "reset-password/en": {} } })),
    /reset-password/,
  );
});

test("the logo hook exists and is refused until filled in", () => {
  assert.throws(() => planTenant(settled(), { ...desired, hooks: { logoUrl: "https://x/logo.svg" } }), OutsideSliceError);
});

test("an application the tenant lacks is an error, never created", () => {
  const s = settled();
  assert.throws(() => planTenant({ ...s, clients: {} }, desired), /never creates applications/);
});

test("the executor refuses a request outside the slice, whatever built the plan", () => {
  for (const [m, p] of [
    ["DELETE", "clients/abc"], ["PATCH", "tenants/settings/flags"],
    ["PUT", "prompts/reset-password/custom-text/en"], ["POST", "users"], ["PATCH", "attack-protection/suspicious-ip-throttling"],
  ] as const) {
    assert.throws(() => assertOwnedRequest(m, p), /not a request this script owns/, `${m} ${p}`);
  }
  assertOwnedRequest("GET", "users"); // reading is not writing
  assertOwnedRequest("PUT", "guardian/policies");
});

/* ------------------------------ the executor ------------------------------ */

interface Sent { method: string; path: string; body: unknown }

/** A fetch that never leaves the process. `script` answers by "METHOD path"; the default is 200. */
function stubFetch(script: Record<string, { status: number; body?: unknown }> = {}) {
  const sent: Sent[] = [];
  const fn: FetchLike = async (url, init) => {
    const path = url.replace(/^https:\/\/tenant\.example\/api\/v2\//, "");
    const method = init?.method ?? "GET";
    if (method !== "GET") sent.push({ method, path, body: init?.body ? JSON.parse(init.body) : undefined });
    const hit = script[`${method} ${path}`] ?? { status: 200, body: {} };
    return { status: hit.status, ok: hit.status < 300, text: async () => JSON.stringify(hit.body ?? {}) };
  };
  return { sent, api: createManagement("tenant.example", "token", fn) };
}

const noSleep = async () => {};
const fresh = async () => planTenant(await readTenant(fixtureApi(), desired), desired);

test("applying the recorded plan sends each request in order, and the new ids flow through", async () => {
  const { sent, api } = stubFetch({
    "POST connections": { status: 201, body: { id: "con_new" } },
    "POST actions/actions": { status: 201, body: { id: "act_new" } },
    "GET actions/actions/act_new": { status: 200, body: { status: "built" } },
  });
  const results = await applyPlan(api, await fresh(), { sleep: noSleep });
  assert.ok(results.every((r) => r.outcome.status === "applied"), JSON.stringify(results.map((r) => r.outcome)));
  assert.deepEqual(
    sent.map((s) => `${s.method} ${s.path}`),
    [
      "PATCH tenants/settings",
      "PATCH clients/web_client_id", "PATCH clients/web_client_id", "PATCH clients/web_client_id",
      "PATCH custom-domains/cd_placeholder", "PATCH connections/con_placeholder",
      "POST connections", "PATCH connections/con_new/clients",
      "PATCH attack-protection/bot-detection", "PATCH attack-protection/breached-password-detection",
      "POST actions/actions", "POST actions/actions/act_new/deploy", "PATCH actions/triggers/post-login/bindings",
      "PUT guardian/policies", "PATCH branding/themes/theme-id",
      "PUT prompts/login/custom-text/en", "PUT prompts/signup/custom-text/en",
    ],
  );
  const bind = sent.find((s) => s.path.endsWith("bindings"))!.body as { bindings: { ref: { value: string } }[] };
  assert.equal(bind.bindings[0]!.ref.value, "act_new");
  assert.deepEqual(sent.find((s) => s.path === "guardian/policies")!.body, []);
  assert.equal((sent[0]!.body as { friendly_name: string }).friendly_name, "Khipu");
});

test("a 402 is reported as needing a paid plan, not retried, and the rest goes on", async () => {
  const { sent, api } = stubFetch({
    "PATCH attack-protection/breached-password-detection": { status: 402, body: { message: "payment required" } },
    "POST connections": { status: 201, body: { id: "con_new" } },
    "POST actions/actions": { status: 201, body: { id: "act_new" } },
    "GET actions/actions/act_new": { status: 200, body: { status: "built" } },
  });
  const results = await applyPlan(api, await fresh(), { sleep: noSleep });
  const breached = results.find((r) => r.change.kind === "breached-password")!;
  assert.equal(breached.outcome.status, "needs-paid-plan");
  assert.equal(sent.filter((s) => s.path.includes("breached")).length, 1, "never retried");
  assert.ok(results.filter((r) => r.outcome.status === "applied").length > 5, "later steps still ran");
});

test("Auth0's 400 'upgrade your subscription' is a paid-plan refusal too, and the rest goes on", async () => {
  /* What the real free-plan tenant answered for breached-password detection; the
     run halted on it with the Action, policy, theme and text unapplied. */
  const { sent, api } = stubFetch({
    "PATCH attack-protection/breached-password-detection": {
      status: 400, body: { statusCode: 400, error: "Bad Request", message: "Please upgrade your subscription to enforce breached password detection" },
    },
    "POST connections": { status: 201, body: { id: "con_new" } },
    "POST actions/actions": { status: 201, body: { id: "act_new" } },
    "GET actions/actions/act_new": { status: 200, body: { status: "built" } },
  });
  const results = await applyPlan(api, await fresh(), { sleep: noSleep });
  const breached = results.find((r) => r.change.kind === "breached-password")!;
  assert.equal(breached.outcome.status, "needs-paid-plan");
  assert.equal(sent.filter((s) => s.path.includes("breached")).length, 1, "never retried");
  assert.ok(results.filter((r) => r.outcome.status === "applied").length > 5, "later steps still ran");
});

test("any other 400 still halts the plan", async () => {
  const { api } = stubFetch({
    "PATCH attack-protection/breached-password-detection": { status: 400, body: { message: "Payload validation error" } },
    "POST connections": { status: 201, body: { id: "con_new" } },
  });
  const results = await applyPlan(api, await fresh(), { sleep: noSleep });
  assert.equal(results.find((r) => r.change.kind === "breached-password")!.outcome.status, "failed");
  assert.ok(results.some((r) => r.outcome.status === "skipped"), "later steps did not run");
});

test("a 402 on the Action leaves the policy asking everyone", async () => {
  const { sent, api } = stubFetch({
    "POST connections": { status: 201, body: { id: "con_new" } },
    "POST actions/actions": { status: 402, body: {} },
  });
  const results = await applyPlan(api, await fresh(), { sleep: noSleep });
  const mfa = results.find((r) => r.change.kind === "mfa-policy")!;
  assert.equal(mfa.outcome.status, "skipped");
  assert.ok(!sent.some((s) => s.path === "guardian/policies"));
});

test("any other failure stops the run, so a half-applied tenant is a prefix of the plan", async () => {
  const { sent, api } = stubFetch({
    "PATCH attack-protection/bot-detection": { status: 500, body: { message: "boom" } },
    "POST connections": { status: 201, body: { id: "con_new" } },
  });
  const results = await applyPlan(api, await fresh(), { sleep: noSleep });
  const failed = results.findIndex((r) => r.outcome.status === "failed");
  assert.equal(results[failed]!.change.kind, "bot-detection");
  assert.ok(results.slice(failed + 1).every((r) => r.outcome.status === "skipped"));
  assert.ok(!sent.some((s) => s.path.startsWith("guardian")));
});

test("a deployed Action is read from Auth0's all_changes_deployed, so a second run plans no redeploy", async () => {
  /* The shape the real tenant returns: no `deployed` field at all. */
  const code = desired.action.code;
  const api = fixtureApi({
    "actions/actions?triggerId=post-login": { status: 200, body: { actions: [
      { id: "act_1", name: "khipu-second-factor-for-passwords", status: "built", all_changes_deployed: true },
    ] } },
    "actions/actions/act_1": { status: 200, body: { id: "act_1", code } },
  });
  const current = await readTenant(api, desired);
  assert.equal(current.action?.deployed, true);
  assert.ok(!planTenant(current, desired).some((c) => c.kind === "action" && c.op === "deploy"), "no redeploy planned");
});

test("a new Action is deployed only once it has built", async () => {
  let polls = 0;
  const sent: string[] = [];
  const fn: FetchLike = async (url, init) => {
    const path = url.split("/api/v2/")[1]!;
    const method = init?.method ?? "GET";
    sent.push(`${method} ${path}`);
    const body = method === "POST" && path === "actions/actions" ? { id: "a" }
      : method === "GET" ? { status: ++polls < 3 ? "pending" : "built" } : {};
    return { status: 200, ok: true, text: async () => JSON.stringify(body) };
  };
  const results = await applyPlan(
    createManagement("tenant.example", "t", fn),
    [
      { kind: "action", op: "create", id: undefined, name: "n", code: "c", runtime: "node22" },
      { kind: "action", op: "deploy", id: undefined },
    ],
    { sleep: noSleep },
  );
  assert.deepEqual(results.map((r) => r.outcome.status), ["applied", "applied"]);
  assert.equal(polls, 3);
  assert.equal(sent.at(-1), "POST actions/actions/a/deploy");
});

test("an equal tenant sends nothing at all", async () => {
  const { sent, api } = stubFetch();
  assert.deepEqual(await applyPlan(api, planTenant(settled(), desired)), []);
  assert.deepEqual(sent, []);
});

/* ------------------------------- credentials ------------------------------ */

test("credentials: an env token wins; else the existing M2M client; else a clear error", async () => {
  const never: FetchLike = async () => { throw new Error("must not be called"); };
  assert.equal(await resolveToken({ AUTH0_MGMT_TOKEN: "short-lived", AUTH0_M2M_CLIENT_ID: "x" }, never), "short-lived");

  let asked: { url: string; body: string } | undefined;
  const m2m: FetchLike = async (url, init) => {
    asked = { url, body: init!.body! };
    return { status: 200, ok: true, text: async () => JSON.stringify({ access_token: "from-m2m" }) };
  };
  const env = { AUTH0_DOMAIN: "tenant.example", AUTH0_M2M_CLIENT_ID: "id", AUTH0_M2M_CLIENT_SECRET: "s" };
  assert.equal(await resolveToken(env, m2m), "from-m2m");
  assert.equal(asked!.url, "https://tenant.example/oauth/token");
  assert.match(asked!.body, /client_credentials/);

  await assert.rejects(resolveToken({}, never), /no credentials/);
});

test("the action is found by its name", () => {
  assert.equal(desired.action.name, SECOND_FACTOR_ACTION_NAME);
});

/* The Action's own code, run against a fake `event` and `api`. The plan tests
   above only prove the code is deployed; these prove what it does at sign-in. */
const runAction = (event: unknown) => {
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
  const api = {
    multifactor: { enable: record("multifactor.enable") },
    authentication: { challengeWithAny: record("challengeWithAny"), enrollWithAny: record("enrollWithAny") },
  };
  const exports: { onExecutePostLogin?: (event: unknown, api: unknown) => unknown } = {};
  new Function("exports", desired.action.code)(exports);
  exports.onExecutePostLogin!(event, api);
  return calls;
};
const signIn = (strategy: string, user: object = {}, methods: { name: string }[] = [{ name: "pwd" }]) =>
  ({ connection: { strategy }, user, authentication: { methods } });

test("THE TENANT DOES NOT LIST A USER'S FACTORS: a password sign-in by an enrolled user is challenged, never sent to enrol", () => {
  /* What the live tenant handed the Action on 2026-10-12: a user holding an
     authenticator app, a recovery code and two passkeys, and no `enrolledFactors`.
     Choosing between challenge and enrol on that field asked an enrolled user to
     enrol, which Auth0 refuses, and nobody with a password could sign in. */
  assert.deepEqual(runAction(signIn("auth0")), [["multifactor.enable", "any", { allowRememberBrowser: false }]]);
  // A user with nothing enrolled takes the same call; Auth0 offers enrolment.
  assert.deepEqual(runAction(signIn("auth0", { enrolledFactors: [] })), [["multifactor.enable", "any", { allowRememberBrowser: false }]]);
});

test("the second factor is asked of passwords only, and once per session", () => {
  for (const strategy of ["email", "google-oauth2", "webauthn"]) assert.deepEqual(runAction(signIn(strategy)), [], strategy);
  assert.deepEqual(runAction(signIn("auth0", {}, [{ name: "pwd" }, { name: "mfa" }])), []);
});

/* ------------------------------ the sender (khipu-private#311) ------------------------------ */

const KEY = "re_SECRET_do_not_print_123";
const withKey = desiredTenant({ ...BASE_ENV, AUTH0_EMAIL_FROM: "no-reply@khipu.example.com", AUTH0_WEB_CLIENT_IDS: WEB, AUTH0_M2M_CLIENT_ID: M2M, RESEND_API_KEY: KEY }, readThemeTokens(css));
const settledWithKey = (): TenantState => ({
  ...settled(),
  emailConnection: { id: "con_email", enabledClients: [WEB], options: { ...structuredClone(withKey.emailConnection.options) } },
});

test("no key: the provider and the templates are left alone, and the plan says so in one line", () => {
  assert.equal(desired.emailProvider, undefined);
  assert.deepEqual(planTenant(settled(), desired), []);
  const notes = planNotes(settled(), desired);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /no RESEND_API_KEY.*built-in sender stays.*templates are not changed/);
  // An existing provider is never removed, and the note says it stays.
  const have = { ...settled(), emailProvider: { name: "smtp", host: "h", port: 1, user: "u", defaultFrom: "a@b" } };
  assert.deepEqual(planTenant(have, desired), []);
  assert.match(planNotes(have, desired)[0]!, /smtp provider left as it is/);
});

test("key set, no provider yet: the provider and both templates are created, the key is masked in the plan", () => {
  const plan = planTenant(settledWithKey(), withKey);
  assert.deepEqual(plan.map((c) => c.kind), ["email-provider", "email-template", "email-template"]);
  const provider = plan[0]!;
  assert.ok(provider.kind === "email-provider" && provider.op === "create");
  assert.deepEqual(provider.body.credentials, { smtp_host: "smtp.resend.com", smtp_port: 465, smtp_user: "resend", smtp_pass: KEY });
  assert.equal(provider.body.default_from_address, "no-reply@khipu.example.com");
  const printed = describePlan(plan).join("\n");
  assert.ok(!printed.includes(KEY), "the key must not be printed");
  assert.match(printed, /\*{4,}/);
  assert.deepEqual(planNotes(settledWithKey(), withKey), []);
});

test("the templates carry Auth0's Liquid variables and the plain-language promises", () => {
  const t = withKey.emailTemplates;
  assert.match(t.verify_email!.body, /\{\{ url \}\}/);
  assert.match(t.reset_email!.body, /\{\{ url \}\}/);
  assert.match(withKey.emailConnection.options.template as string, /\{\{ code \}\}/);
  for (const body of [t.verify_email!.body, t.reset_email!.body, withKey.emailConnection.options.template as string]) {
    assert.match(body, /If this was not you/);
  }
  assert.equal(t.verify_email!.from, "Khipu <no-reply@khipu.example.com>");
});

test("templates are diffed: a matching one is no change, an edited one is an update to the changed fields", () => {
  const s = settledWithKey();
  s.emailProvider = { name: "smtp", host: "smtp.resend.com", port: 465, user: "resend", defaultFrom: "no-reply@khipu.example.com" };
  s.emailTemplates = structuredClone(withKey.emailTemplates);
  assert.deepEqual(planTenant(s, withKey), []);
  s.emailTemplates.reset_email = { ...s.emailTemplates.reset_email!, subject: "old" };
  const plan = planTenant(s, withKey);
  assert.equal(plan.length, 1);
  const c = plan[0]!;
  assert.ok(c.kind === "email-template" && c.op === "update" && c.name === "reset_email");
  assert.deepEqual(c.fields, ["subject"]);
});

test("the passwordless code email is updated on the connection, keeping options that are not ours", () => {
  const s = settledWithKey();
  s.emailProvider = { name: "smtp", host: "smtp.resend.com", port: 465, user: "resend", defaultFrom: "no-reply@khipu.example.com" };
  s.emailTemplates = structuredClone(withKey.emailTemplates);
  s.emailConnection!.options = { ...s.emailConnection!.options, template: "old", extra: 1 };
  const plan = planTenant(s, withKey);
  const c = plan[0]!;
  assert.ok(c.kind === "connection" && c.op === "update-options");
  assert.deepEqual(c.fields, ["template"]);
  assert.equal(c.options.extra, 1);
  assert.equal(c.options.template, withKey.emailConnection.options.template);
});

test("the provider and templates are applied through owned requests only", async () => {
  const { sent, api } = stubFetch();
  const results = await applyPlan(api, planTenant(settledWithKey(), withKey), { sleep: noSleep });
  assert.ok(results.every((r) => r.outcome.status === "applied"));
  assert.deepEqual(sent.map((s) => `${s.method} ${s.path}`), ["POST emails/provider", "POST email-templates", "POST email-templates"]);
  assert.throws(() => assertOwnedRequest("PATCH", "email-templates/welcome_email"), /not a request this script owns/);
  assert.throws(() => assertOwnedRequest("DELETE", "emails/provider"), /not a request this script owns/);
});

test("reading the recorded tenant finds no provider and no templates", async () => {
  const current = await readTenant(fixtureApi(), desired);
  assert.equal(current.emailProvider, undefined);
  assert.deepEqual(current.emailTemplates, {});
});

test("a template outside the two owned is refused", () => {
  const bad = { ...withKey, emailTemplates: { ...withKey.emailTemplates, welcome_email: withKey.emailTemplates.verify_email! } };
  assert.throws(() => planTenant(settledWithKey(), bad), /welcome_email/);
});


/* ------------------------- a rate-limited tenant (429) ------------------------- */

function limitedFetch(limited: number, retryAfter?: string) {
  let calls = 0;
  const fn: FetchLike = async () => {
    calls++;
    const status = calls <= limited ? 429 : 200;
    return { status, ok: status === 200, text: async () => (status === 200 ? "{}" : ""), headers: { get: (n: string) => (n === "retry-after" ? (retryAfter ?? null) : null) } };
  };
  return { fn, calls: () => calls };
}

test("a 429 is retried with growing waits, then succeeds", async () => {
  const { fn, calls } = limitedFetch(2);
  const waits: number[] = [];
  const api = createManagement("tenant.example", "t", fn, { sleep: async (ms) => void waits.push(ms) });
  const r = await api.request("GET", "guardian/policies");
  assert.equal(r.status, 200);
  assert.equal(calls(), 3);
  assert.deepEqual(waits, [600, 1200]);
});

test("Retry-After is honoured, and writes are retried the same way", async () => {
  const { fn } = limitedFetch(1, "2");
  const waits: number[] = [];
  const api = createManagement("tenant.example", "t", fn, { sleep: async (ms) => void waits.push(ms) });
  assert.equal((await api.request("PATCH", "tenants/settings", { friendly_name: "Khipu" })).status, 200);
  assert.deepEqual(waits, [2000]);
});

test("it gives up after eight tries with a plain message", async () => {
  const { fn, calls } = limitedFetch(99);
  const api = createManagement("tenant.example", "t", fn, { sleep: async () => {} });
  await assert.rejects(api.request("GET", "guardian/policies"), /slow down.*8 tries/);
  assert.equal(calls(), 8);
});

test("reads can be spaced with a gap before each request", async () => {
  const { fn } = limitedFetch(0);
  const waits: number[] = [];
  const api = createManagement("tenant.example", "t", fn, { gapMs: 250, sleep: async (ms) => void waits.push(ms) });
  await api.request("GET", "guardian/policies");
  await api.request("GET", "guardian/policies");
  assert.deepEqual(waits, [250, 250]);
});


/* ------------------------------ passkeys (khipu-private#309) ------------------------------ */

test("passkeys: the recorded tenant needs the grant, our origin, the relying party and the switch", async () => {
  const plan = planTenant(await readTenant(fixtureApi(), desired), desired);
  const clients = plan.flatMap((c) => (c.kind === "client" ? [c] : []));
  assert.deepEqual(clients.map((c) => c.field), ["grant_types", "web_origins", "allowed_origins"]);
  assert.ok(clients[0]!.to.includes(PASSKEY_GRANT));
  assert.ok(clients[0]!.to.includes(PASSWORDLESS_OTP_GRANT), "and the email code's grant beside it");
  assert.deepEqual(clients[1]!.to, [ORIGIN]);
  const rp = plan.find((c) => c.kind === "custom-domain");
  assert.ok(rp?.kind === "custom-domain");
  assert.deepEqual([rp.domain, rp.from, rp.to], ["login.khipu.example.com", undefined, "khipu.example.com"]);
  const db = plan.find((c) => c.kind === "database-connection");
  assert.ok(db?.kind === "database-connection");
  const methods = db.options.authentication_methods as Record<string, unknown>;
  assert.deepEqual(methods.passkey, { enabled: true });
  assert.deepEqual(methods.password, { enabled: true }, "passwords stay on");
  assert.ok(db.options.passkey_options, "the tenant's own passkey options are kept");
  assert.equal(db.options.passwordPolicy, "good");
});

test("passkeys: the custom domain exists, so the plan never creates it and a settled tenant has no domain step", () => {
  const s = settled();
  assert.ok(!kinds(s).includes("custom-domain"));
  const plan = planTenant({ ...s, customDomains: [{ ...s.customDomains[0]!, relyingPartyId: undefined }] }, desired);
  assert.deepEqual(plan.map((c) => c.kind), ["custom-domain"]);
  assert.ok(!JSON.stringify(plan).includes('"create"'), "no create of a custom domain");
  assert.throws(() => assertOwnedRequest("POST", "custom-domains"), /not a request this script owns/);
  assert.throws(() => assertOwnedRequest("DELETE", "custom-domains/cd_1"), /not a request this script owns/);
});

test("passkeys: a missing or unverified custom domain stops the plan with a plain message", () => {
  const s = settled();
  assert.throws(() => planTenant({ ...s, customDomains: [] }, desired), /never creates one/);
  assert.throws(() => planTenant({ ...s, customDomains: [{ ...s.customDomains[0]!, status: "pending_verification" }] }, desired), /not "ready"/);
});

test("passkeys: a wrong relying party is a change from its old value, and the plan warns what it costs", () => {
  const s = settled();
  const plan = planTenant({ ...s, customDomains: [{ ...s.customDomains[0]!, relyingPartyId: "login.khipu.example.com" }] }, desired);
  assert.deepEqual(describePlan(plan).map((l) => /relying party "login.khipu.example.com" -> "khipu.example.com".*stop working/.test(l)), [true]);
});

test("passkeys: another origin already allowed is kept, ours is added", () => {
  const s = settled();
  const other = "https://other.example";
  const plan = planTenant({ ...s, clients: { ...s.clients, [WEB]: { ...s.clients[WEB]!, webOrigins: [other] } } }, desired);
  const c = plan[0];
  assert.ok(c?.kind === "client" && c.field === "web_origins");
  assert.deepEqual(c.to, [other, ORIGIN]);
});

test("passkeys: the switch is one field, and everything else on the connection is sent back untouched", () => {
  const s = settled();
  const db = s.databaseConnection!;
  const off = { ...db, options: { ...db.options, extra: 1, authentication_methods: { passkey: { enabled: false, keep: "me" }, password: { enabled: true } } } };
  const plan = planTenant({ ...s, databaseConnection: off }, desired);
  assert.deepEqual(plan.map((c) => c.kind), ["database-connection"]);
  const sent = plan[0]!;
  assert.ok(sent.kind === "database-connection");
  assert.equal(sent.options.extra, 1);
  assert.deepEqual((sent.options.authentication_methods as Record<string, unknown>).passkey, { enabled: true, keep: "me" });
  assert.throws(() => planTenant({ ...s, databaseConnection: undefined }, desired), /never creates it/);
});

test("passkeys: the app's address and domain are configuration, and the relying party defaults to the app's host", () => {
  const custom = desiredTenant(
    { AUTH0_WEB_CLIENT_IDS: WEB, APP_BASE_URL: "https://app.example.org/path", AUTH0_CUSTOM_DOMAIN: "login.example.org", AUTH0_RELYING_PARTY_ID: "example.org" },
    readThemeTokens(css),
  );
  assert.deepEqual(custom.passkeys.webOrigins, ["https://app.example.org"]);
  assert.equal(custom.passkeys.customDomain, "login.example.org");
  assert.equal(custom.passkeys.relyingPartyId, "example.org");
  assert.deepEqual(desired.passkeys, {
    customDomain: "login.khipu.example.com", relyingPartyId: "khipu.example.com",
    databaseConnection: "Username-Password-Authentication", webOrigins: [ORIGIN],
  });
});

test("passkeys: the executor sends the relying party to the custom domain and nothing else there", async () => {
  const { sent, api } = stubFetch();
  const s = settled();
  const plan = planTenant({ ...s, customDomains: [{ ...s.customDomains[0]!, relyingPartyId: undefined }] }, desired);
  await applyPlan(api, plan, { sleep: noSleep });
  assert.deepEqual(sent.map((r) => `${r.method} ${r.path}`), ["PATCH custom-domains/cd_1"]);
  assert.deepEqual(sent[0]!.body, { relying_party_identifier: "khipu.example.com" });
});
