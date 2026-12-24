/**
 * The Auth0 tenant Khipu wants, declared in code. khipu-private#305, ADR-0014.
 *
 * WHY CODE AND NOT THE DASHBOARD. Sign-in is the front door, and every setting
 * that guards it lives in somebody else's database. A box ticked in a dashboard is
 * undocumented, unreviewed and cannot be reproduced in a second tenant; here each
 * choice is a line with its reason, reviewed like any other change, and
 * `planTenant` shows what the tenant would become before anything is sent.
 *
 * THE OWNED SLICE is exactly the fields below. Everything else in the tenant (the
 * database connection, other applications, the factors themselves, email
 * templates other than the two in ./emails.ts, the log streams) is somebody's hand-made configuration and is never
 * read into the plan, never diffed and never written. See `OWNED` in ./plan.ts.
 *
 * This file imports nothing: it is data and one parser, so a test can build the
 * desired state without a file system, an environment or a network.
 */
import { AUTH0_TEST_SENDER, CODE_EMAIL_BODY, CODE_EMAIL_SUBJECT, CODE_LIFETIME_SECONDS, emailTemplates, senderFor } from "./emails";
import type { CustomText, DesiredTenant, Theme } from "./types";

/** The name the tenant shows people: in emails, on the sign-in screen, in the Dashboard's switcher. */
export const TENANT_NAME = "Khipu";

/** Name of the passwordless email connection. Auth0's own default for the strategy. */
export const EMAIL_CONNECTION_NAME = "email";

/** Our Action's name. The plan finds it by name, so renaming it creates a second one. */
export const SECOND_FACTOR_ACTION_NAME = "khipu-second-factor-for-passwords";

/** Auth0's Actions runtime. Node 22 is what the tenant's `sandbox_version` reports as available. */
export const ACTIONS_RUNTIME = "node22";

/* ---------------------------------------------------------------------------
   The second factor, as a post-login Action.

   WHY AN ACTION AND NOT THE TENANT POLICY. Guardian's `all-applications` policy
   asks every sign-in for a second factor, including a passkey (already two
   factors: the device and the biometric) and an emailed code (which proves the
   inbox). Asking those again is friction with no security in it, and the first
   thing a person would feel about Khipu's sign-in. The policy is therefore OFF
   and the Action asks only when the connection's strategy is `auth0`, the
   username-password database: the one method whose single factor is a secret that
   can be phished or reused.

   `strategy` and not the connection NAME: the name is whatever somebody called it
   in a dashboard; the strategy is what the connection IS. A password sign-in on a
   renamed database connection must still be challenged.

   `multifactor.enable`, NOT A CHOICE BETWEEN `challengeWithAny` AND
   `enrollWithAny`. The first version chose on `event.user.enrolledFactors`, and
   this tenant does not fill that field: on 2026-10-12 it arrived empty for a user
   holding an authenticator app, a recovery code and two passkeys, the Action asked
   that user to ENROL, Auth0 refused ("the user is already enrolled in MFA"), and
   nobody with a password could sign in. `enable("any")` leaves the choice to
   Auth0, which knows the enrolments: an enrolled user is challenged with what they
   have, anyone else is offered the tenant's enabled factors, and no SMS is among
   them (scripts/auth0-mfa.ts says why).
--------------------------------------------------------------------------- */
export const SECOND_FACTOR_ACTION_CODE = `/**
 * Khipu: ask for a second factor on password sign-ins only.
 * Managed by scripts/auth0-tenant.ts; edit it there, not here.
 */
exports.onExecutePostLogin = async (event, api) => {
  // Passkeys and emailed codes are already strong on their own; Google has its own checks.
  if (event.connection.strategy !== "auth0") return;

  // Do not ask twice in one session (silent re-authentication, token refresh).
  const methods = event.authentication?.methods ?? [];
  if (methods.some((m) => m.name === "mfa")) return;

  // Auth0 knows who is enrolled: it challenges them, and offers enrolment to the rest.
  // Never branch on event.user.enrolledFactors; this tenant leaves it empty.
  api.multifactor.enable("any", { allowRememberBrowser: false });
};
`;

/* ---------------------------------------------------------------------------
   The Universal Login theme, from the app's own tokens.
--------------------------------------------------------------------------- */

/** The few design tokens the sign-in screen is built from, as CSS values. */
export interface ThemeTokens {
  background: string;
  foreground: string;
  card: string;
  primary: string;
  primaryForeground: string;
  muted: string;
  border: string;
  destructive: string;
  pos: string;
  /** The Register green in the light palette (`#00583a`). */
  brand: string;
  /** The brand in the dark palette (`#69d6aa`); the page itself stays light, see below. */
  brandDark: string;
  radiusPx: number;
}

/**
 * Read the tokens out of `globals.css` text rather than restating them, so the
 * sign-in page cannot drift from the app. The LIGHT palette drives the theme:
 * Universal Login has one theme, not two, and a login page that ignores the OS
 * preference is a smaller surprise than one whose colours have quietly diverged.
 * The dark brand is read too, so a later dark-aware page does not re-parse.
 */
export function readThemeTokens(css: string): ThemeTokens {
  // Bounded to the `:root` block. Not `indexOf(".dark")`: the custom-variant
  // declaration at the top of the file contains that string and comes BEFORE
  // `:root`, so the slice came out empty and every token read as missing.
  const start = css.indexOf(":root");
  const end = css.indexOf(".dark {", start);
  if (start === -1 || end === -1) throw new Error("could not find the :root and .dark blocks in globals.css");
  const light = css.slice(start, end);
  const dark = css.slice(end);

  const token = (block: string, name: string): string => {
    const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
    if (!m) throw new Error(`--${name} is not defined in globals.css`);
    return m[1]!.trim();
  };
  const radius = token(light, "radius");
  const n = parseFloat(radius);

  return {
    background: token(light, "background"),
    foreground: token(light, "foreground"),
    card: token(light, "card"),
    primary: token(light, "primary"),
    primaryForeground: token(light, "primary-foreground"),
    muted: token(light, "muted-foreground"),
    border: token(light, "border"),
    destructive: token(light, "destructive"),
    pos: token(light, "pos"),
    brand: token(light, "brand"),
    brandDark: token(dark, "brand"),
    // Auth0 wants pixels; the app thinks in rem.
    radiusPx: Math.round(radius.endsWith("rem") ? n * 16 : n),
  };
}

export function khipuTheme(t: ThemeTokens): Theme {
  const inner = Math.max(4, t.radiusPx - 3);
  return {
    displayName: TENANT_NAME,
    borders: {
      button_border_radius: inner,
      button_border_weight: 1,
      buttons_style: "rounded",
      input_border_radius: inner,
      input_border_weight: 1,
      inputs_style: "rounded",
      show_widget_shadow: false, // the app uses flat cards with a hairline border
      widget_border_weight: 1,
      widget_corner_radius: t.radiusPx,
    },
    colors: {
      // The focus ring is the brand here too, so the sign-in screen and the app
      // agree about what the accent is.
      base_focus_color: t.brand,
      base_hover_color: t.primary,
      body_text: t.foreground,
      captcha_widget_theme: "auto",
      error: t.destructive,
      header: t.foreground,
      icons: t.muted,
      input_background: t.card,
      input_border: t.border,
      input_filled_text: t.foreground,
      input_labels_placeholders: t.muted,
      links_focused_components: t.brand,
      primary_button: t.primary,
      primary_button_label: t.primaryForeground,
      secondary_button_border: t.border,
      secondary_button_label: t.foreground,
      success: t.pos,
      widget_background: t.card,
      widget_border: t.border,
    },
    fonts: {
      // No custom font file: the app inherits the system stack, which is the
      // fastest first paint and needs no licence.
      font_url: "",
      reference_text_size: 16,
      body_text: { bold: false, size: 100 },
      buttons_text: { bold: false, size: 100 },
      input_labels: { bold: false, size: 100 },
      links: { bold: true, size: 100 },
      links_style: "normal",
      subtitle: { bold: false, size: 87.5 },
      title: { bold: true, size: 150 },
    },
    page_background: { background_color: t.background, background_image_url: "", page_layout: "center" },
    widget: {
      header_text_alignment: "center",
      logo_height: 44,
      logo_position: "center",
      // Empty until the logo exists (khipu-private#309 fills it through `hooks.logoUrl`).
      logo_url: "",
      social_buttons_layout: "bottom",
    },
  };
}

/* ---------------------------------------------------------------------------
   Plain-language custom text. The owner's voice: short, no jargon, says what
   will happen. "Sign in" and "create an account", never "authenticate" or
   "credentials".
--------------------------------------------------------------------------- */
export const CUSTOM_TEXT: Record<string, CustomText> = {
  "login/en": {
    login: {
      title: "Welcome back",
      description: "Sign in with your email and password. For your safety we will ask for a second step.",
      buttonText: "Sign in",
      separatorText: "or",
      forgotPasswordText: "Forgot your password?",
      signupActionText: "New to Khipu?",
      signupActionLinkText: "Create an account",
    },
  },
  "signup/en": {
    signup: {
      title: "Create your account",
      description: "Your money, in one place, and only yours to read. Use an email you can open.",
      buttonText: "Create account",
      separatorText: "or",
      loginActionText: "Already have an account?",
      loginActionLinkText: "Sign in",
    },
  },
};

/** What the environment names: the Khipu web apps and the account-service machine client. */
export interface TenantEnv {
  [key: string]: string | undefined;
  /** Comma-separated client ids of the Khipu web applications. */
  AUTH0_WEB_CLIENT_IDS?: string | undefined;
  /** The web app's own client id; used when the list above is unset. */
  AUTH0_CLIENT_ID?: string | undefined;
  AUTH0_M2M_CLIENT_ID?: string | undefined;
  /** Where Khipu's own pages are served; the SDK already reads it. Required: the origin Auth0 allows is derived from it. */
  APP_BASE_URL?: string | undefined;
  /** The Auth0 custom domain people sign in on. Required: it is a DNS name only the operator controls. */
  AUTH0_CUSTOM_DOMAIN?: string | undefined;
  /** The passkey relying party. Required: no host can be guessed from the others (see `desiredTenant`). */
  AUTH0_RELYING_PARTY_ID?: string | undefined;
  /** The address Khipu's emails come from. Required once `RESEND_API_KEY` is set: the domain must be one the operator has verified. */
  AUTH0_EMAIL_FROM?: string | undefined;
  /** The database connection that carries passwords and passkeys. */
  AUTH0_DB_CONNECTION?: string | undefined;
  /** Resend's API key. Unset means the email provider is left exactly as it is. */
  RESEND_API_KEY?: string | undefined;
}

/**
 * Resend, as Auth0's documented SMTP provider. Auth0's `POST /emails/provider`
 * lists a `resend` name, but its credentials schema documents only `api_key` for
 * Mandrill, SendGrid, SparkPost and Mailgun and `smtp_*` for SMTP; the SMTP form
 * is the one both vendors document, so that is the one used.
 *   Auth0: https://auth0.com/docs/api/management/v2/emails/post-provider
 *   Resend: https://resend.com/docs/send-with-smtp (smtp.resend.com, user `resend`,
 *   password = the API key; 465 is implicit TLS).
 */
export const RESEND_SMTP = { host: "smtp.resend.com", port: 465, user: "resend" } as const;

/**
 * NO DOMAIN IS DEFAULTED HERE (ADR-0014 decision 2). This file once carried the
 * maintainer's own domains as fallbacks, so an operator who forgot a variable
 * would have configured THEIR tenant with SOMEONE ELSE'S origin, custom domain
 * and sender, and a passkey is bound to its relying party for ever. A missing
 * value is an error that names the variable instead.
 */
function required(env: TenantEnv, name: keyof TenantEnv & string, why: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`set ${name}: ${why}`);
  return v;
}

/** Auth0's own name for the default database connection. */
export const DEFAULT_DB_CONNECTION = "Username-Password-Authentication";
/** Auth0's name for the passkey grant: https://auth0.com/docs/authenticate/database-connections/passkeys/passkey-apis#enable-the-passkey-grant */
export const PASSKEY_GRANT = "urn:okta:params:oauth:grant-type:webauthn";
/**
 * Auth0's name for the passwordless one-time-code grant, which the email-code
 * form on `/login` needs to EXCHANGE the code it sent at `/oauth/token`
 * (https://auth0.com/docs/get-started/applications/application-grant-types).
 *
 * khipu-private#326: nothing declared it, so `--apply` reported nothing to do while every
 * code was refused with "Grant type … not allowed for the client" — the code
 * arrived, and no care in pasting it could ever have signed anybody in.
 */
export const PASSWORDLESS_OTP_GRANT = "http://auth0.com/oauth/grant-type/passwordless/otp";

/** The origin of a URL: what Allowed Web Origins holds. Throws on something that is not a URL. */
export function originOf(url: string): string {
  return new URL(url).origin;
}

export function desiredTenant(env: TenantEnv, tokens: ThemeTokens): DesiredTenant {
  // By id from the environment, never written here: a client id is public but it
  // identifies a tenant, and this file is reviewed in the open.
  const listed = (env.AUTH0_WEB_CLIENT_IDS ?? env.AUTH0_CLIENT_ID ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (listed.length === 0) {
    throw new Error("name the Khipu web applications: set AUTH0_WEB_CLIENT_IDS (comma-separated) or AUTH0_CLIENT_ID");
  }

  const appBaseUrl = required(env, "APP_BASE_URL", "the public address of this Khipu, e.g. https://khipu.example.com");
  const customDomain = required(env, "AUTH0_CUSTOM_DOMAIN", "the Auth0 custom domain people sign in on, e.g. login.khipu.example.com");
  // REQUIRED, NOT DERIVED. The relying party must be a suffix of BOTH the app's
  // host and the custom domain, and a passkey is bound to it for ever. The app's
  // own host is the tempting default and is wrong as soon as the app sits on a
  // subdomain: `app.example.com` does not cover `login.example.com`, so every
  // passkey ceremony on the custom domain would be refused. Only the operator
  // knows which parent they own.
  const relyingPartyId = required(env, "AUTH0_RELYING_PARTY_ID", "the parent domain of the app and the custom domain that passkeys bind to, e.g. khipu.example.com");

  const apiKey = env.RESEND_API_KEY?.trim();
  // Without a key nothing here may claim the Khipu sender: Auth0 would refuse to
  // send from an unverified domain and sign-in emails would stop.
  const from = apiKey ? required(env, "AUTH0_EMAIL_FROM", "the sender address on a domain verified with Resend, e.g. no-reply@khipu.example.com") : undefined;
  const sender = from ? senderFor(from) : AUTH0_TEST_SENDER;

  return {
    friendlyName: TENANT_NAME,
    webClientIds: [...new Set(listed)],
    m2mClientId: env.AUTH0_M2M_CLIENT_ID?.trim() || undefined,

    // `from`, `subject`, `syntax` and `template` (the passwordless code email, in
    // plain words: ./emails.ts) are owned and kept to this. Every other option on an
    // existing connection is left as the tenant has it, merged under these on write.
    emailConnection: {
      name: EMAIL_CONNECTION_NAME,
      options: {
        from: sender,
        subject: CODE_EMAIL_SUBJECT,
        syntax: "liquid",
        template: CODE_EMAIL_BODY,
        // A six-digit code that lives five minutes: long enough to open the inbox, short enough to be useless later.
        totp: { time_step: CODE_LIFETIME_SECONDS, length: 6 },
        authParams: { scope: "openid email profile" },
        brute_force_protection: true,
        // Registration is open to anyone who can reach Khipu (ADR-0014 decision 3).
        disable_signup: false,
        non_persistent_attrs: [],
      },
    },

    emailProvider: apiKey
      ? { name: "smtp", ...RESEND_SMTP, pass: apiKey, defaultFrom: from! }
      : undefined,
    emailTemplates: emailTemplates(sender),

    // `when_risky` and not `always`: a captcha on every sign-in punishes everyone to
    // slow down a few bots. Password RESET is left to the tenant: it is not ours.
    botDetection: { challengePasswordPolicy: "when_risky", challengePasswordlessPolicy: "when_risky" },

    // `block` stops a sign-up or sign-in using a password found in a public breach;
    // `user_notification` tells the person why. Plan-gated: a 402 is reported, not retried.
    breachedPassword: { enabled: true, method: "standard", shields: ["block", "user_notification"] },

    // Off: the Action below asks, and only where it is worth asking. See its comment.
    mfaPolicies: [],
    action: {
      name: SECOND_FACTOR_ACTION_NAME,
      code: SECOND_FACTOR_ACTION_CODE,
      runtime: ACTIONS_RUNTIME,
      bindingName: "Second factor for passwords",
    },

    theme: khipuTheme(tokens),
    customText: CUSTOM_TEXT,

    // The logo is still a later ticket; planTenant refuses a value until then.
    hooks: {},

    passkeys: {
      customDomain,
      relyingPartyId,
      databaseConnection: env.AUTH0_DB_CONNECTION?.trim() || DEFAULT_DB_CONNECTION,
      webOrigins: [originOf(appBaseUrl)],
    },
  };
}
