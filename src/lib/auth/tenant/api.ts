/**
 * The Management API side of the tenant script: authenticate, READ the owned
 * slice into a `TenantState`, and EXECUTE a plan. khipu-private#305, ADR-0014.
 *
 * Everything takes a `fetch` so a test can stand a stub in; no test in this repo
 * reaches Auth0. The pure half (what to change) is ./plan.ts; this is the half
 * that has to be careful with a network.
 *
 * CREDENTIALS, in order, and never a new application:
 *   1. `AUTH0_MGMT_TOKEN`: a short-lived Management API token the operator got
 *      from their own session (the Dashboard's API Explorer, or the Auth0 CLI).
 *      Nothing long-lived is created for this script, and nothing is stored.
 *   2. The EXISTING machine-to-machine application (`AUTH0_M2M_CLIENT_ID` and
 *      `AUTH0_M2M_CLIENT_SECRET`): it holds only the scopes docs/self-hosting/auth0.md grants it,
 *      so most writes will be refused. That is the point: widening it to run this
 *      script is the thing not to do. Use 1 for the writes.
 */
import { SECOND_FACTOR_ACTION_NAME } from "./desired";
import type { Change, CustomText, DesiredTenant, Plan, TenantState } from "./types";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
  /** Present on a real `Response`; a stub may omit it. Read for `Retry-After`. */
  headers?: { get(name: string): string | null };
}>;

export interface ApiResponse { status: number; body: unknown }

export interface Management {
  request(method: string, path: string, body?: unknown): Promise<ApiResponse>;
}

/** The variables the script reads. */
export interface CredentialEnv {
  [key: string]: string | undefined;
  AUTH0_DOMAIN?: string | undefined;
  AUTH0_MGMT_TOKEN?: string | undefined;
  AUTH0_M2M_CLIENT_ID?: string | undefined;
  AUTH0_M2M_CLIENT_SECRET?: string | undefined;
}

export async function resolveToken(env: CredentialEnv, fetchFn: FetchLike): Promise<string> {
  if (env.AUTH0_MGMT_TOKEN) return env.AUTH0_MGMT_TOKEN;
  const { AUTH0_DOMAIN: domain, AUTH0_M2M_CLIENT_ID: id, AUTH0_M2M_CLIENT_SECRET: secret } = env;
  if (!domain || !id || !secret) {
    throw new Error(
      "no credentials: set AUTH0_MGMT_TOKEN (a short-lived Management API token), " +
        "or AUTH0_DOMAIN with AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET",
    );
  }
  const res = await fetchFn(`https://${domain}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: id, client_secret: secret, audience: `https://${domain}/api/v2/` }),
  });
  if (!res.ok) throw new Error(`could not get a Management API token (${res.status})`);
  const { access_token } = JSON.parse(await res.text()) as { access_token?: string };
  if (!access_token) throw new Error("the token response carried no access_token");
  return access_token;
}

/**
 * THE LAST LAYER OF THE SLICE. Whatever built the plan, a request is sent only if
 * its method and path are ones an owned change produces. A new owned resource
 * means a new line here, which is where a reviewer sees it.
 */
const OWNED_REQUESTS: [method: string, path: RegExp][] = [
  ["PATCH", /^tenants\/settings$/],
  ["POST", /^connections$/],
  ["PATCH", /^connections\/[\w|-]+\/clients$/],
  ["PATCH", /^connections\/[\w|-]+$/],
  ["POST", /^emails\/provider$/],
  ["PATCH", /^emails\/provider$/],
  ["POST", /^email-templates$/],
  ["PATCH", /^email-templates\/(verify_email|reset_email)$/],
  ["PATCH", /^clients\/[\w-]+$/],
  ["PATCH", /^custom-domains\/[\w-]+$/],
  ["PATCH", /^attack-protection\/(bot-detection|breached-password-detection)$/],
  ["POST", /^actions\/actions$/],
  ["PATCH", /^actions\/actions\/[\w-]+$/],
  ["POST", /^actions\/actions\/[\w-]+\/deploy$/],
  ["PATCH", /^actions\/triggers\/post-login\/bindings$/],
  ["PUT", /^guardian\/policies$/],
  ["POST", /^branding\/themes$/],
  ["PATCH", /^branding\/themes\/[\w-]+$/],
  ["PUT", /^prompts\/(login|signup)\/custom-text\/[a-z-]+$/],
];

export function assertOwnedRequest(method: string, path: string): void {
  if (method === "GET") return;
  if (!OWNED_REQUESTS.some(([m, re]) => m === method && re.test(path))) {
    throw new Error(`refusing ${method} ${path}: not a request this script owns`);
  }
}

/** The free plan answers a burst of calls with 429; these are how patiently we ask again. */
export const RETRY_FIRST_MS = 600;
export const RETRY_TRIES = 8;
/** Never wait longer than this for one retry, whatever `Retry-After` says. */
const RETRY_CAP_MS = 30_000;

export interface ManagementOptions {
  /** Injected so a test does not sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** A pause before every request, so reads are spaced instead of a burst. */
  gapMs?: number;
}

export function createManagement(domain: string, token: string, fetchFn: FetchLike, opts: ManagementOptions = {}): Management {
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = opts.gapMs ?? 0;
  return {
    async request(method, path, body) {
      assertOwnedRequest(method, path);
      for (let attempt = 1; ; attempt++) {
        if (gap > 0) await sleep(gap);
        const res = await fetchFn(`https://${domain}/api/v2/${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (res.status === 429) {
          if (attempt >= RETRY_TRIES) {
            throw new Error(`Auth0 is asking us to slow down (429) and still did after ${RETRY_TRIES} tries on ${method} ${path}; wait a minute and run it again.`);
          }
          // Auth0's own answer wins; without one, double each time from 600ms.
          const asked = Number(res.headers?.get("retry-after"));
          const wait = Number.isFinite(asked) && asked > 0 ? asked * 1000 : RETRY_FIRST_MS * 2 ** (attempt - 1);
          await sleep(Math.min(wait, RETRY_CAP_MS));
          continue;
        }
        const text = await res.text();
        let parsed: unknown = null;
        if (text) { try { parsed = JSON.parse(text); } catch { parsed = text; } }
        return { status: res.status, body: parsed };
      }
    },
  };
}

/* ------------------------------ read the slice ----------------------------- */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === "object" ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

async function mustGet(api: Management, path: string, allow404 = false): Promise<unknown> {
  const r = await api.request("GET", path);
  if (r.status === 404 && allow404) return undefined;
  if (r.status < 200 || r.status >= 300) throw new Error(`GET ${path} failed (${r.status}); is the token allowed to read it?`);
  return r.body;
}

export async function readTenant(api: Management, desired: DesiredTenant): Promise<TenantState> {
  const settings = obj(await mustGet(api, "tenants/settings"));

  const emailList = arr(await mustGet(api, "connections?strategy=email"));
  const email = emailList.map(obj).find((c) => c.name === desired.emailConnection.name) ?? obj(emailList[0]);
  let emailConnection: TenantState["emailConnection"];
  if (str(email.id)) {
    const clients = obj(await mustGet(api, `connections/${String(email.id)}/clients`));
    emailConnection = {
      id: String(email.id),
      enabledClients: arr(clients.clients).map((c) => String(obj(c).client_id)),
      options: obj(email.options),
    };
  }

  // Auth0 answers 404 for "no provider" and never returns the credentials.
  const prov = obj(await mustGet(api, "emails/provider", true));
  const creds = obj(prov.credentials);
  const emailProvider: TenantState["emailProvider"] = str(prov.name)
    ? {
        name: str(prov.name)!,
        host: str(creds.smtp_host) ?? "",
        port: Number(creds.smtp_port ?? 0),
        user: str(creds.smtp_user) ?? "",
        defaultFrom: str(prov.default_from_address) ?? "",
      }
    : undefined;

  const emailTemplates: TenantState["emailTemplates"] = {};
  for (const name of Object.keys(desired.emailTemplates)) {
    const t = await mustGet(api, `email-templates/${name}`, true);
    if (t === undefined) continue;
    const o = obj(t);
    emailTemplates[name] = {
      body: str(o.body) ?? "",
      subject: str(o.subject) ?? "",
      from: str(o.from) ?? "",
      syntax: str(o.syntax) ?? "",
      urlLifetimeInSeconds: Number(o.urlLifetimeInSeconds ?? 0),
    };
  }

  const clients: TenantState["clients"] = {};
  const ids = [...desired.webClientIds, ...(desired.m2mClientId ? [desired.m2mClientId] : [])];
  for (const id of ids) {
    const c = await mustGet(api, `clients/${id}?fields=client_id,grant_types,web_origins,allowed_origins`, true);
    if (c !== undefined) {
      const o = obj(c);
      clients[id] = { grantTypes: arr(o.grant_types).map(String), webOrigins: arr(o.web_origins).map(String), allowedOrigins: arr(o.allowed_origins).map(String) };
    }
  }

  const customDomains = arr(await mustGet(api, "custom-domains")).map(obj).map((d) => ({
    id: String(d.custom_domain_id),
    domain: str(d.domain) ?? "",
    status: str(d.status) ?? "",
    relyingPartyId: str(d.relying_party_identifier),
  }));
  const dbList = arr(await mustGet(api, `connections?strategy=auth0&name=${encodeURIComponent(desired.passkeys.databaseConnection)}`)).map(obj);
  const dbFound = dbList.find((c) => c.name === desired.passkeys.databaseConnection);
  const databaseConnection: TenantState["databaseConnection"] = dbFound
    ? { id: String(dbFound.id), name: String(dbFound.name), options: obj(dbFound.options) }
    : undefined;

  const bot = obj(await mustGet(api, "attack-protection/bot-detection"));
  const breached = obj(await mustGet(api, "attack-protection/breached-password-detection"));
  const policies = arr(await mustGet(api, "guardian/policies")).map(String);

  const actionList = arr(obj(await mustGet(api, "actions/actions?triggerId=post-login")).actions).map(obj);
  const found = actionList.find((a) => a.name === SECOND_FACTOR_ACTION_NAME);
  let action: TenantState["action"];
  if (found) {
    const full = obj(await mustGet(api, `actions/actions/${String(found.id)}`));
    /* AUTH0 CALLS IT `all_changes_deployed`; there is no `deployed` field. Reading
       the wrong name made every Action look undeployed, so each run redeployed it
       and the plan was never empty — found by running the dry run after an apply. */
    action = { id: String(found.id), code: str(full.code) ?? "", deployed: found.all_changes_deployed === true };
  }
  const bindings = arr(obj(await mustGet(api, "actions/triggers/post-login/bindings")).bindings)
    .map(obj)
    .map((b) => ({ actionId: String(obj(b.action).id), displayName: str(b.display_name) ?? str(obj(b.action).name) ?? "" }));

  const theme = obj(await mustGet(api, "branding/themes/default", true));
  const { themeId, ...themeBody } = theme;

  const customText: TenantState["customText"] = {};
  for (const key of Object.keys(desired.customText)) {
    customText[key] = obj(await mustGet(api, `prompts/${key.replace("/", "/custom-text/")}`)) as CustomText;
  }

  return {
    friendlyName: str(settings.friendly_name),
    emailConnection,
    emailProvider,
    emailTemplates,
    clients,
    customDomains,
    databaseConnection,
    botDetection: {
      challengePasswordPolicy: str(bot.challenge_password_policy) ?? "never",
      challengePasswordlessPolicy: str(bot.challenge_passwordless_policy) ?? "never",
    },
    breachedPassword: { enabled: breached.enabled === true },
    mfaPolicies: policies,
    action,
    postLoginBindings: bindings,
    theme: str(themeId) ? { themeId: str(themeId)!, body: themeBody } : undefined,
    customText,
  };
}

/* ------------------------------ execute a plan ----------------------------- */

export type Outcome =
  | { status: "applied" }
  | { status: "needs-paid-plan" }
  | { status: "skipped"; why: string }
  | { status: "failed"; why: string };

export interface Applied { change: Change; outcome: Outcome }

export interface ApplyOptions {
  /** Waits between polls while a new Action builds. Injected so a test does not sleep. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * A plan-gated feature does not always answer 402. Applying breached-password
 * detection on the free plan answered `400 "Please upgrade your subscription to
 * enforce breached password detection"` on the real tenant, and the run stopped
 * there with half the plan unapplied. Matched on the message because the status is
 * shared with genuine bad requests; anything else that is a 400 still halts.
 */
function isUpgradeRefusal(r: ApiResponse): boolean {
  if (r.status !== 400) return false;
  const message = (r.body as { message?: unknown } | undefined)?.message;
  return typeof message === "string" && /upgrade your subscription/i.test(message);
}

/** An Action is built asynchronously; deploying before it is `built` is a 400. */
const BUILD_POLLS = 15;
const BUILD_POLL_MS = 1000;

/**
 * Run the plan in order. STOPS at the first failure, so a half-applied tenant is
 * always a PREFIX of the plan, which re-running completes. A 402 is the one error
 * that does not stop it: it means the tenant's plan does not include the feature,
 * which is a fact about the account and no retry changes it, so it is reported as
 * "needs a paid plan" and the rest goes on.
 */
export async function applyPlan(api: Management, plan: Plan, opts: ApplyOptions = {}): Promise<Applied[]> {
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const results: Applied[] = [];
  let createdAction: string | undefined;
  let secondFactorInPlace = true;
  let halted = false;

  const send = async (method: string, path: string, body?: unknown): Promise<ApiResponse> => {
    const r = await api.request(method, path, body);
    if (r.status === 402 || isUpgradeRefusal(r)) throw new PaidPlanError();
    if (r.status < 200 || r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r;
  };

  for (const change of plan) {
    if (halted) { results.push({ change, outcome: { status: "skipped", why: "an earlier step failed" } }); continue; }
    if (change.kind === "mfa-policy" && !secondFactorInPlace) {
      results.push({ change, outcome: { status: "skipped", why: "the Action that replaces it is not in place, so the policy keeps asking everyone" } });
      continue;
    }
    try {
      switch (change.kind) {
        case "tenant":
          await send("PATCH", "tenants/settings", { [change.field]: change.to });
          break;
        case "connection":
          if (change.op === "create") {
            const r = await send("POST", "connections", change.body);
            await send("PATCH", `connections/${String(obj(r.body).id)}/clients`, change.clients.map((c) => ({ client_id: c, status: true })));
          } else if (change.op === "update-options") {
            await send("PATCH", `connections/${change.id}`, { options: change.options });
          } else {
            await send("PATCH", `connections/${change.id}/clients`, change.clients.map((c) => ({ client_id: c, status: true })));
          }
          break;
        case "email-provider":
          await send(change.op === "create" ? "POST" : "PATCH", "emails/provider", change.body);
          break;
        case "email-template":
          if (change.op === "create") await send("POST", "email-templates", change.body);
          else await send("PATCH", `email-templates/${change.name}`, change.body);
          break;
        case "client":
          await send("PATCH", `clients/${change.id}`, { [change.field]: change.to });
          break;
        case "custom-domain":
          await send("PATCH", `custom-domains/${change.id}`, { relying_party_identifier: change.to });
          break;
        case "database-connection":
          await send("PATCH", `connections/${change.id}`, { options: change.options });
          break;
        case "bot-detection":
          await send("PATCH", "attack-protection/bot-detection", change.patch);
          break;
        case "breached-password":
          await send("PATCH", "attack-protection/breached-password-detection", change.patch);
          break;
        case "action":
          if (change.op === "create") {
            const r = await send("POST", "actions/actions", {
              name: change.name,
              supported_triggers: [{ id: "post-login", version: "v3" }],
              code: change.code,
              runtime: change.runtime,
            });
            createdAction = String(obj(r.body).id);
            await waitUntilBuilt(api, createdAction, sleep);
          } else if (change.op === "update") {
            await send("PATCH", `actions/actions/${change.id}`, { code: change.code, runtime: change.runtime });
            await waitUntilBuilt(api, change.id!, sleep);
          } else {
            await send("POST", `actions/actions/${change.id ?? createdAction}/deploy`);
          }
          break;
        case "bindings":
          await send("PATCH", "actions/triggers/post-login/bindings", {
            bindings: change.bindings.map((b) => ({ ref: { type: "action_id", value: b.actionId ?? createdAction }, display_name: b.displayName })),
          });
          break;
        case "mfa-policy":
          await send("PUT", "guardian/policies", change.to);
          break;
        case "theme":
          if (change.op === "create") await send("POST", "branding/themes", change.body);
          else await send("PATCH", `branding/themes/${change.id}`, change.body);
          break;
        case "custom-text":
          await send("PUT", `prompts/${change.prompt}/custom-text/${change.language}`, change.body);
          break;
      }
      results.push({ change, outcome: { status: "applied" } });
    } catch (e) {
      if (e instanceof PaidPlanError) {
        results.push({ change, outcome: { status: "needs-paid-plan" } });
        if (change.kind === "action" || change.kind === "bindings") secondFactorInPlace = false;
      } else {
        results.push({ change, outcome: { status: "failed", why: e instanceof Error ? e.message : String(e) } });
        halted = true;
      }
    }
  }
  return results;
}

class PaidPlanError extends Error {}

async function waitUntilBuilt(api: Management, id: string, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (let i = 0; i < BUILD_POLLS; i++) {
    const r = await api.request("GET", `actions/actions/${id}`);
    const status = str(obj(r.body).status);
    if (status === "built") return;
    if (status === "failed") throw new Error(`the Action failed to build`);
    await sleep(BUILD_POLL_MS);
  }
  throw new Error("the Action did not finish building in time; re-run to continue");
}
