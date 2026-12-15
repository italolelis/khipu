/* Sign-in mode is selected here rather than independently by the session and
   bearer adapters. Keep the resolver free of SDK construction and database
   access so a configuration error is reported before either is used. */
import { readFileSync } from "node:fs";

export type AuthEnvironment = Readonly<Record<string, string | undefined>>;
export type OidcConfig = {
  mode: "oidc";
  issuer: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  appBaseUrl: string;
  logoutUrl?: string;
};
export type AuthConfig = { mode: "single-user" } | { mode: "auth0" } | OidcConfig;

/** Whether readers sign in at all: false only in single-user mode. One answer for every caller. */
export function hasSignInProvider(config: AuthConfig = resolveAuthConfig()): boolean {
  return config.mode !== "single-user";
}

/** File access is the only effect, injected for configuration tests. */
export type SecretFileReader = (path: string) => string;

function readSecretFile(path: string): string {
  // Runtime secret mounts must not make Turbopack trace the working directory.
  return readFileSync(/* turbopackIgnore: true */ path, "utf8");
}

let processConfig: AuthConfig | undefined;

/** Runtime configuration is immutable; explicit environments remain a pure test seam. */
export function resolveAuthConfig(env?: AuthEnvironment, read: SecretFileReader = readSecretFile): AuthConfig {
  if (env !== undefined) return resolveEnvironment(env, read);
  return processConfig ??= resolveEnvironment(process.env, read);
}

// What an Auth0 deployment must set for the web app to sign anyone in.
const AUTH0_REQUIRED = ["AUTH0_DOMAIN", "AUTH0_CLIENT_ID", "AUTH0_CLIENT_SECRET"] as const;

// Every variable an OIDC deployment must set, the two secrets in either form.
const OIDC_REQUIRED = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_SESSION_SECRET", "APP_BASE_URL"] as const;
const OIDC_SECRETS: ReadonlySet<string> = new Set(["OIDC_CLIENT_SECRET", "OIDC_SESSION_SECRET"]);
// Any of these opts into OIDC. APP_BASE_URL is shared with Auth0 and does not by itself.
const OIDC_OPT_IN = [
  ...OIDC_REQUIRED.filter(name => name !== "APP_BASE_URL"),
  "OIDC_LOGOUT_URL", "OIDC_CLIENT_SECRET_FILE", "OIDC_SESSION_SECRET_FILE",
];

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Plain HTTP is acceptable only to this machine (localhost, 127.0.0.1, [::1]): a local test provider, or a local Khipu. */
export function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * A URL variable, checked at boot rather than at the first sign-in (khipu-private#394, story 28).
 * `secure`: the session cookie is `__Host-`, which a browser keeps only when Secure, so
 * an http:// APP_BASE_URL is a sign-in that loops; openid-client will not speak to an
 * http:// issuer. A logout URL is only ever a redirect, so it need only parse.
 */
function urlOf(env: AuthEnvironment, name: string, secure: boolean): string {
  const value = env[name]?.trim() ?? "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL.`);
  }
  if (secure && url.protocol !== "https:" && !isLoopback(url)) {
    throw new Error(`${name} must use https; plain http is allowed only for a loopback host (localhost, 127.0.0.1, [::1]).`);
  }
  return value;
}

/** Select one adapter or reject an incomplete/contradictory deployment. */
function resolveEnvironment(env: AuthEnvironment, read: SecretFileReader): AuthConfig {
  /* A HALF-SET AUTH0 BLOCK STOPS THE APP, IT DOES NOT SWITCH SIGN-IN OFF (F-53147c6660). This used
     to keep a truthiness check on all three and fall back to single-user mode, so a misspelled or
     unmounted AUTH0_CLIENT_SECRET silently opened every page as the one stored user, the same
     failure the OIDC branch below already refuses. The web app's own credentials, the client id
     or secret, are what say sign-in was intended; AUTH0_DOMAIN alone is also read by the tenant
     scripts and the Management API, so it is not an opt-in by itself. */
  const set = (name: string) => Boolean(env[name]?.trim());
  const auth0 = AUTH0_REQUIRED.every(set);
  if (!auth0 && (set("AUTH0_CLIENT_ID") || set("AUTH0_CLIENT_SECRET"))) {
    throw new Error(`Incomplete Auth0 configuration: missing ${AUTH0_REQUIRED.filter(name => !set(name)).join(", ")}.`);
  }
  if (!OIDC_OPT_IN.some(name => env[name]?.trim())) return { mode: auth0 ? "auth0" : "single-user" };

  if (auth0) throw new Error("Auth0 and OIDC are both configured; unset one sign-in provider.");
  const missing = OIDC_REQUIRED.filter(name =>
    !env[name]?.trim() && !(OIDC_SECRETS.has(name) && env[`${name}_FILE`]?.trim()));
  if (missing.length) throw new Error(`Incomplete OIDC configuration: missing ${missing.join(", ")}.`);

  const sessionSecret = secret(env, "OIDC_SESSION_SECRET", read);
  // Hashing a short password does not add entropy against offline cookie forgery.
  if (Buffer.byteLength(sessionSecret, "utf8") < 32) {
    const name = env.OIDC_SESSION_SECRET_FILE?.trim() ? "OIDC_SESSION_SECRET_FILE" : "OIDC_SESSION_SECRET";
    throw new Error(`${name} must contain at least 32 bytes.`);
  }
  return {
    mode: "oidc",
    issuer: urlOf(env, "OIDC_ISSUER", true),
    clientId: env.OIDC_CLIENT_ID?.trim() ?? "",
    clientSecret: secret(env, "OIDC_CLIENT_SECRET", read),
    sessionSecret,
    appBaseUrl: urlOf(env, "APP_BASE_URL", true),
    logoutUrl: env.OIDC_LOGOUT_URL?.trim() ? urlOf(env, "OIDC_LOGOUT_URL", false) : undefined,
  };
}

function secret(env: AuthEnvironment, name: string, read: SecretFileReader): string {
  const file = env[`${name}_FILE`]?.trim();
  // Environment secrets stay verbatim; file whitespace is a mount artifact.
  // Present: `resolveEnvironment` refused a missing one before asking.
  if (!file) return env[name] ?? "";
  let contents: string;
  try {
    contents = read(file).trim();
  } catch {
    // A failed mount must not silently use an old environment credential.
    throw new Error(`${name}_FILE could not be read.`);
  }
  if (!contents) throw new Error(`${name}_FILE is empty.`);
  return contents;
}

/* ---------------------------------------------------------------------------
   WHO THE OPERATOR SAYS OWNS THE UNCLAIMED SELF-HOSTED ROW (F-d3924c79d8).

   A database that ran before sign-in was switched on holds one user with every row
   of data and no Identity, and `resolveSignIn` hands that row to ONE first sign-in.
   "The first verified sign-in" was the whole rule, so on an instance with registration
   open (Auth0's database connection lets anyone register) an outsider arriving before
   the owner took their finances. The operator now names the owner, either way:

     KHIPU_OWNER_EMAIL   matched against a VERIFIED email, case-insensitively
     KHIPU_OWNER_SUB     matched against the provider subject exactly, Auth0's
                         `auth0|...` or `google-oauth2|...`; the sturdier of the two

   Either one matching is enough. NEITHER SET MEANS NOBODY IS HANDED THE ROW (fail
   closed): the sign-in gets a user of its own and the reason is logged, since an
   owner who forgot the variable would otherwise see an empty Khipu with no message.
   Read on each call, not at import, so a test and an operator can both set it.
--------------------------------------------------------------------------- */
export type OwnerClaim = { email: string | null; sub: string | null };

export function resolveOwner(env: AuthEnvironment = process.env): OwnerClaim {
  const email = env.KHIPU_OWNER_EMAIL?.trim().toLowerCase();
  const sub = env.KHIPU_OWNER_SUB?.trim();
  return { email: email || null, sub: sub || null };
}
