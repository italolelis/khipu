/**
 * `planTenant`: what would have to change for the tenant to match the declaration.
 * Pure: no network, no clock, no environment. khipu-private#305, ADR-0014.
 *
 * THE PLAN IS THE PRODUCT. A dry run prints it; an apply executes exactly it; a
 * test asserts it. Because it is a pure diff of two values, "what will this do to
 * my tenant" has one answer and it can be read before anything is sent, which is
 * the whole reason this is a script and not a sequence of clicks.
 *
 * THE SLICE IS ENFORCED, NOT PROMISED. Three layers, because each catches what the
 * others cannot:
 *   1. `TenantState` has no field for anything unowned, so the planner cannot see
 *      what it must not touch (the database connection, other applications).
 *   2. `assertWithinSlice` refuses a DESIRED value with a key outside `OWNED`, so
 *      "also set the allowlist while you are there" is an error, not a quiet edit.
 *   3. `assertOwnedRequest` (./api.ts) refuses to SEND a request whose path is not
 *      one the plan kinds above can produce, however the plan was built.
 *
 * ADDITIVE WHERE A WRITE REPLACES. Several Management API writes replace a whole
 * list (grant types, trigger bindings, a screen's custom text). A plan that sent
 * only our entries would silently delete somebody else's, so each such change is
 * computed as "current plus ours" and never as "ours".
 */
import { PASSKEY_GRANT, PASSWORDLESS_OTP_GRANT } from "./desired";
import type { Change, CustomText, DesiredTenant, Plan, TenantState } from "./types";

/** Raised when the declaration asks for something outside what this script owns. */
export class OutsideSliceError extends Error {
  override name = "OutsideSliceError";
}

/**
 * The keys of each owned object. A key not listed here is somebody else's setting
 * (`allowlist` on bot detection, `identifiers` in the theme): present in the
 * tenant, invisible to the plan, and refused if the declaration names it.
 */
export const OWNED = {
  desired: ["friendlyName", "webClientIds", "m2mClientId", "emailConnection", "emailProvider", "emailTemplates", "botDetection", "breachedPassword", "mfaPolicies", "action", "theme", "customText", "hooks", "passkeys"],
  passkeys: ["customDomain", "relyingPartyId", "databaseConnection", "webOrigins"],
  botDetection: ["challengePasswordPolicy", "challengePasswordlessPolicy"],
  breachedPassword: ["enabled", "method", "shields"],
  emailConnection: ["name", "options"],
  emailProvider: ["name", "host", "port", "user", "pass", "defaultFrom"],
  emailTemplate: ["body", "subject", "from", "syntax", "urlLifetimeInSeconds"],
  emailTemplateNames: ["verify_email", "reset_email"],
  /** The options of the passwordless connection this script keeps to the declaration; the rest is the tenant's. */
  connectionOptions: ["from", "subject", "syntax", "template", "totp"],
  action: ["name", "code", "runtime", "bindingName"],
  theme: ["displayName", "borders", "colors", "fonts", "page_background", "widget"],
  prompts: ["login", "signup"],
} as const;

/** Which ticket fills each hook, for the refusal message. */
const HOOK_OWNER: Record<string, string> = {
  logoUrl: "the logo ticket",
};

function only(label: string, value: object, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new OutsideSliceError(`${label}.${key} is outside what this script owns (${allowed.join(", ")})`);
    }
  }
}

export function assertWithinSlice(d: DesiredTenant): void {
  only("desired", d, OWNED.desired);
  only("botDetection", d.botDetection, OWNED.botDetection);
  only("breachedPassword", d.breachedPassword, OWNED.breachedPassword);
  only("emailConnection", d.emailConnection, OWNED.emailConnection);
  if (d.emailProvider) only("emailProvider", d.emailProvider, OWNED.emailProvider);
  for (const [name, t] of Object.entries(d.emailTemplates)) {
    if (!(OWNED.emailTemplateNames as readonly string[]).includes(name)) {
      throw new OutsideSliceError(`email template "${name}" is outside what this script owns (${OWNED.emailTemplateNames.join(", ")})`);
    }
    only(`emailTemplates.${name}`, t, OWNED.emailTemplate);
  }
  only("action", d.action, OWNED.action);
  only("theme", d.theme, OWNED.theme);
  for (const key of Object.keys(d.customText)) {
    const prompt = key.split("/")[0]!;
    if (!(OWNED.prompts as readonly string[]).includes(prompt)) {
      throw new OutsideSliceError(`custom text for the "${prompt}" prompt is outside what this script owns`);
    }
  }
  only("passkeys", d.passkeys, OWNED.passkeys);
  for (const [hook, value] of Object.entries(d.hooks)) {
    if (value !== undefined) {
      throw new OutsideSliceError(
        `hooks.${hook} is not implemented yet; ${HOOK_OWNER[hook] ?? "a later ticket"} fills it in`,
      );
    }
  }
}

/** The leaf paths where `want` is not what `have` holds. Extra keys in `have` are not differences: they are not ours. */
export function differences(have: unknown, want: unknown, path = ""): string[] {
  if (want !== null && typeof want === "object" && !Array.isArray(want)) {
    const h = have !== null && typeof have === "object" ? (have as Record<string, unknown>) : {};
    return Object.entries(want as Record<string, unknown>).flatMap(([k, v]) =>
      differences(h[k], v, path ? `${path}.${k}` : k),
    );
  }
  return JSON.stringify(have) === JSON.stringify(want) ? [] : [path];
}

const union = (have: string[], want: string[]) => [...have, ...want.filter((w) => !have.includes(w))];

export function planTenant(current: TenantState, desired: DesiredTenant): Plan {
  assertWithinSlice(desired);
  const plan: Change[] = [];

  /* 1. The display name. */
  if (current.friendlyName !== desired.friendlyName) {
    plan.push({ kind: "tenant", field: "friendly_name", from: current.friendlyName, to: desired.friendlyName });
  }

  /* 2. Grants. Web apps run the code flow, refresh, the passkey grant and the
        emailed one-time code's grant (khipu-private#326: the form sends a code it cannot
        exchange without it); the account service runs client_credentials.
        Additive: a grant somebody else enabled stays. The web apps also allow Khipu's own origin (Allowed Web
        Origins, and Allowed Origins (CORS), which Auth0's passkey page asks for
        beside the relying party). */
  const need: [string, string[], boolean][] = desired.webClientIds
    .map((id) => [id, ["authorization_code", "refresh_token", PASSKEY_GRANT, PASSWORDLESS_OTP_GRANT], true]);
  if (desired.m2mClientId) need.push([desired.m2mClientId, ["client_credentials"], false]);
  for (const [id, grants, isWeb] of need) {
    const client = current.clients[id];
    if (!client) throw new OutsideSliceError(`application ${id} does not exist in the tenant; this script never creates applications`);
    const to = union(client.grantTypes, grants);
    if (to.length !== client.grantTypes.length) plan.push({ kind: "client", id, field: "grant_types", from: client.grantTypes, to });
    if (!isWeb) continue;
    const origins: ["web_origins" | "allowed_origins", string[]][] = [["web_origins", client.webOrigins], ["allowed_origins", client.allowedOrigins]];
    for (const [field, have] of origins) {
      const withOurs = union(have, desired.passkeys.webOrigins);
      if (withOurs.length !== have.length) plan.push({ kind: "client", id, field, from: have, to: withOurs });
    }
  }

  /* 2b. The custom domain and the passkey relying party (khipu-private#309, ADR-0014).
         The relying party is a property of the CUSTOM DOMAIN: Auth0's Management API
         documents `relying_party_identifier` on PATCH /api/v2/custom-domains/{id}
         ("Relying Party ID (rpId) to be used for Passkeys on this custom domain",
         which "must be equal to or a registrable domain suffix of the domain";
         https://auth0.com/docs/api/management/v2/custom-domains/patch-custom-domains-by-id).
         It is NOT in tenants/settings or on the connection. The domain is only
         recognised and diffed, never created: creating one needs DNS the owner does. */
  const wantDomain = desired.passkeys.customDomain;
  const domain = current.customDomains.find((d) => d.domain === wantDomain);
  if (!domain) {
    throw new OutsideSliceError(
      `the custom domain ${wantDomain} does not exist in the tenant; this script never creates one. Add and verify it in the Auth0 Dashboard (Branding, Custom Domains) first.`,
    );
  }
  if (domain.status !== "ready") {
    throw new OutsideSliceError(`the custom domain ${wantDomain} is "${domain.status}", not "ready"; finish its DNS check in the Dashboard first.`);
  }
  if (domain.relyingPartyId !== desired.passkeys.relyingPartyId) {
    plan.push({ kind: "custom-domain", id: domain.id, domain: wantDomain, from: domain.relyingPartyId, to: desired.passkeys.relyingPartyId });
  }

  /* 2c. Passkeys on the database connection. Auth0 stores the switch at
         `options.authentication_methods.passkey.enabled`
         (https://auth0.com/docs/authenticate/database-connections/passkeys/configure-passkey-policy).
         A PATCH of `options` replaces the whole object, so send the tenant's own
         plus ours; passwords stay enabled, which Auth0 requires beside passkeys. */
  const db = current.databaseConnection;
  if (!db) {
    throw new OutsideSliceError(`the database connection "${desired.passkeys.databaseConnection}" does not exist in the tenant; this script never creates it`);
  }
  const methods = (db.options.authentication_methods ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const passkeyFields = differences(methods.passkey, { enabled: true });
  if (passkeyFields.length) {
    plan.push({
      kind: "database-connection", id: db.id, name: db.name, fields: ["authentication_methods.passkey.enabled"],
      options: { ...db.options, authentication_methods: { ...methods, passkey: { ...(methods.passkey ?? {}), enabled: true } } },
    });
  }

  /* 3. The passwordless email connection and the applications it serves. */
  if (!current.emailConnection) {
    plan.push({
      kind: "connection",
      op: "create",
      body: { name: desired.emailConnection.name, strategy: "email", options: desired.emailConnection.options },
      clients: desired.webClientIds,
    });
  } else {
    // The passwordless code email lives in the connection's options. A PATCH of
    // `options` replaces the whole object, so send the tenant's own plus ours.
    const want = Object.fromEntries(
      Object.entries(desired.emailConnection.options).filter(([k]) => (OWNED.connectionOptions as readonly string[]).includes(k)),
    );
    const optionFields = differences(current.emailConnection.options, want);
    if (optionFields.length) {
      plan.push({
        kind: "connection", op: "update-options", id: current.emailConnection.id,
        options: { ...current.emailConnection.options, ...want }, fields: optionFields,
      });
    }
    const missing = desired.webClientIds.filter((id) => !current.emailConnection!.enabledClients.includes(id));
    if (missing.length) plan.push({ kind: "connection", op: "enable-clients", id: current.emailConnection.id, clients: missing });
  }

  /* 3b. The sender (khipu-private#311). With no key declared the provider is left alone: never
         created, never changed, never removed. The key is not readable back from
         Auth0, so a rotated key is not a difference this plan can see (docs/self-hosting/deploy.md). */
  const p = desired.emailProvider;
  if (p) {
    const have = current.emailProvider;
    const body = {
      name: p.name,
      enabled: true,
      default_from_address: p.defaultFrom,
      credentials: { smtp_host: p.host, smtp_port: p.port, smtp_user: p.user, smtp_pass: p.pass },
    };
    if (!have) plan.push({ kind: "email-provider", op: "create", body });
    else if (have.name !== p.name || have.host !== p.host || have.port !== p.port || have.user !== p.user || have.defaultFrom !== p.defaultFrom) {
      plan.push({ kind: "email-provider", op: "update", body });
    }
  }

  /* 3c. The verification and reset emails. Auth0: "Email template customization is
         not available when using the built-in email provider" (https://auth0.com/docs/customize/email/email-templates),
         so with no provider declared these are no-ops, and `planNotes` says so. */
  for (const [name, want] of p ? Object.entries(desired.emailTemplates) : []) {
    const have = current.emailTemplates[name];
    if (!have) {
      plan.push({ kind: "email-template", op: "create", name, body: { template: name, enabled: true, ...want }, fields: Object.keys(want) });
      continue;
    }
    const fields = differences(have, want);
    if (fields.length) plan.push({ kind: "email-template", op: "update", name, body: { ...want }, fields });
  }

  /* 4. Bot detection on the password and passwordless flows. */
  const botPatch: Record<string, string> = {};
  const botFrom: Record<string, string> = {};
  const bots = [
    ["challenge_password_policy", current.botDetection.challengePasswordPolicy, desired.botDetection.challengePasswordPolicy],
    ["challenge_passwordless_policy", current.botDetection.challengePasswordlessPolicy, desired.botDetection.challengePasswordlessPolicy],
  ] as const;
  for (const [field, have, want] of bots) {
    if (have !== want) { botPatch[field] = want; botFrom[field] = have; }
  }
  if (Object.keys(botPatch).length) plan.push({ kind: "bot-detection", patch: botPatch, from: botFrom });

  /* 5. Breached-password detection. May be plan-gated: the executor reports that. */
  if (current.breachedPassword.enabled !== desired.breachedPassword.enabled) {
    plan.push({
      kind: "breached-password",
      from: current.breachedPassword.enabled,
      patch: { enabled: desired.breachedPassword.enabled, method: desired.breachedPassword.method, shields: desired.breachedPassword.shields },
    });
  }

  /* 6. The second-factor Action: create or update, deploy, bind. ALL BEFORE the
        policy below relaxes: if any step fails the plan stops with the old policy
        still asking everyone, which is the safe side to fail on. */
  const a = desired.action;
  const had = current.action;
  const codeDiffers = !had || had.code !== a.code;
  if (!had) plan.push({ kind: "action", op: "create", id: undefined, name: a.name, code: a.code, runtime: a.runtime });
  else if (codeDiffers) plan.push({ kind: "action", op: "update", id: had.id, name: a.name, code: a.code, runtime: a.runtime });
  if (codeDiffers || !had?.deployed) plan.push({ kind: "action", op: "deploy", id: had?.id });
  const bound = had !== undefined && current.postLoginBindings.some((b) => b.actionId === had.id);
  if (!bound) {
    plan.push({
      kind: "bindings",
      bindings: [...current.postLoginBindings, { actionId: had?.id, displayName: a.bindingName }],
    });
  }

  /* 7. The MFA policy. */
  if (JSON.stringify(current.mfaPolicies) !== JSON.stringify(desired.mfaPolicies)) {
    plan.push({ kind: "mfa-policy", from: current.mfaPolicies, to: desired.mfaPolicies });
  }

  /* 8. The Universal Login theme: only the fields we declare; the rest stays. */
  const themeFields = differences(current.theme?.body, desired.theme);
  if (!current.theme) plan.push({ kind: "theme", op: "create", id: undefined, body: desired.theme, fields: themeFields });
  else if (themeFields.length) plan.push({ kind: "theme", op: "update", id: current.theme.themeId, body: desired.theme, fields: themeFields });

  /* 9. Custom text. A write replaces the screen, so send "current plus ours". */
  for (const [key, screens] of Object.entries(desired.customText)) {
    const [prompt, language] = key.split("/") as [string, string];
    const have = current.customText[key] ?? {};
    const fields = differences(have, screens);
    if (!fields.length) continue;
    const body: CustomText = { ...have };
    for (const [screen, texts] of Object.entries(screens)) body[screen] = { ...(have[screen] ?? {}), ...texts };
    plan.push({ kind: "custom-text", prompt, language, body, fields });
  }

  return plan;
}

/** Plain lines about what the plan deliberately leaves alone; printed beside it, never part of it. */
export function planNotes(current: TenantState, desired: DesiredTenant): string[] {
  if (desired.emailProvider) return [];
  const kept = current.emailProvider ? `${current.emailProvider.name} provider left as it is` : "Auth0's built-in sender stays";
  return [
    `email: no RESEND_API_KEY, so ${kept}; the verification and reset email templates are not changed ` +
      "(Auth0 allows custom templates only with your own provider).",
  ];
}

/** What stands in for a secret in anything printed. */
export const MASK = "******** (from RESEND_API_KEY)";

/** A plan as lines a person can read: what, from, to. */
export function describePlan(plan: Plan): string[] {
  const show = (v: unknown) => (v === undefined ? "(unset)" : JSON.stringify(v));
  return plan.map((c) => {
    switch (c.kind) {
      case "tenant": return `tenant            friendly_name  ${show(c.from)} -> ${show(c.to)}`;
      case "connection": return c.op === "create"
        ? `connection        create "${String(c.body.name)}" (passwordless email) for ${c.clients.length} app(s)`
        : c.op === "update-options"
        ? `connection        passwordless email options: ${c.fields.join(", ")}`
        : `connection        enable email for ${c.clients.length} more app(s)`;
      case "email-provider":
        // The API key is in `c.body.credentials.smtp_pass` and is never read here.
        return `email provider    ${c.op} ${String(c.body.name)} (${String((c.body.credentials as Record<string, unknown>).smtp_host)}), from ${String(c.body.default_from_address)}, key ${MASK}`;
      case "email-template": return `email template    ${c.op} ${c.name}: ${c.fields.join(", ")}`;
      case "client": return `client ${c.id}  ${c.field}  ${show(c.from)} -> ${show(c.to)}`;
      case "custom-domain": return `custom domain     ${c.domain} passkey relying party ${show(c.from)} -> ${show(c.to)} (passkeys made under another one stop working)`;
      case "database-connection": return `database login    "${c.name}": ${c.fields.join(", ")} (passwords stay on)`;
      case "bot-detection": return `bot detection     ${Object.keys(c.patch).map((k) => `${k} ${show(c.from[k])} -> ${show(c.patch[k])}`).join(", ")}`;
      case "breached-password": return `breached password enabled ${show(c.from)} -> ${show(c.patch.enabled)} (may need a paid plan)`;
      case "action": return c.op === "deploy" ? "action            deploy" : `action            ${c.op} "${c.name}"`;
      case "bindings": return `post-login        bind the action (${c.bindings.length} binding(s) in total)`;
      case "mfa-policy": return `mfa policy        ${show(c.from)} -> ${show(c.to)}`;
      case "theme": return `theme             ${c.op} (${c.fields.length} field(s): ${c.fields.join(", ")})`;
      case "custom-text": return `custom text       ${c.prompt}/${c.language}: ${c.fields.join(", ")}`;
    }
  });
}
