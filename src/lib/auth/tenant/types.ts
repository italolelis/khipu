/**
 * The Auth0 tenant, as the one script that configures it sees it. khipu-private#305, ADR-0014.
 *
 * WHY TWO SHAPES. `TenantState` is what the plan compares: the SLICE of the tenant
 * Khipu owns, read out of the Management API and flattened. `DesiredTenant` is the
 * same slice as declared in code (./desired.ts). The planner is a pure function of
 * the two, so a dry run, a test and an apply all see one answer. Anything in the
 * tenant that is not a field here is not read, and so cannot be diffed or written:
 * the slice is enforced by the type before the planner ever runs.
 */

/** The Universal Login theme body, as the Management API spells it. */
export type Theme = Record<string, unknown>;

/** `screen -> key -> text`, for one prompt in one language. */
export type CustomText = Record<string, Record<string, string>>;

export interface TenantState {
  /** The tenant's display name (`friendly_name`); undefined when never set. */
  friendlyName: string | undefined;
  /** The passwordless email connection; undefined when the tenant has none. */
  emailConnection: { id: string; enabledClients: string[]; options: Record<string, unknown> } | undefined;
  /** The tenant's email provider, as read back. Credentials are never returned by Auth0, so none are held. */
  emailProvider: { name: string; host: string; port: number; user: string; defaultFrom: string } | undefined;
  /** The email templates Khipu owns, by Management API name; absent when the tenant has never saved one. */
  emailTemplates: Record<string, EmailTemplate | undefined>;
  /** Grant types of the applications Khipu names, by client id. A client the tenant lacks is absent. */
  clients: Record<string, { grantTypes: string[]; webOrigins: string[]; allowedOrigins: string[] }>;
  /** The tenant's custom domains, as read. Khipu declares one and never creates it. */
  customDomains: { id: string; domain: string; status: string; relyingPartyId: string | undefined }[];
  /** The database connection people sign in on with a password or a passkey; undefined when the tenant lacks it. */
  databaseConnection: { id: string; name: string; options: Record<string, unknown> } | undefined;
  botDetection: { challengePasswordPolicy: string; challengePasswordlessPolicy: string };
  breachedPassword: { enabled: boolean };
  /** Guardian's MFA policy: `["all-applications"]` or `[]`. */
  mfaPolicies: string[];
  /** Our post-login Action, if the tenant has it. */
  action: { id: string; code: string; deployed: boolean } | undefined;
  /** Everything bound to post-login, ours or not: a binding write replaces the list. */
  postLoginBindings: { actionId: string; displayName: string }[];
  /** The default theme; undefined when the tenant has none. */
  theme: { themeId: string; body: Theme } | undefined;
  /** Custom text, keyed `prompt/language`. */
  customText: Record<string, CustomText>;
}

/** One Auth0 email template, the fields Khipu owns. `body` is Liquid HTML. */
export interface EmailTemplate {
  body: string;
  subject: string;
  from: string;
  syntax: string;
  /** How long the link in the email works. */
  urlLifetimeInSeconds: number;
}

/**
 * The email provider Khipu asks for (khipu-private#311). Resend, reached through Auth0's
 * documented SMTP form. `pass` is the API key: it travels in the plan so an apply
 * can send it, and is printed nowhere (see `describePlan`).
 */
export interface EmailProviderDesired {
  name: "smtp";
  host: string;
  port: number;
  user: string;
  pass: string;
  defaultFrom: string;
}

/** What a later ticket fills in. Setting any of these is refused until then. */
export interface TenantHooks {
  logoUrl?: string;
}

export interface DesiredTenant {
  friendlyName: string;
  /** The Khipu web applications the email connection and the code-flow grants serve. */
  webClientIds: string[];
  /** The account-service machine-to-machine application. */
  m2mClientId: string | undefined;
  emailConnection: { name: string; options: Record<string, unknown> };
  /** Undefined when no API key was given: the provider is then left exactly as it is. */
  emailProvider: EmailProviderDesired | undefined;
  /** Keyed by the Management API's template name (`verify_email`, `reset_email`). */
  emailTemplates: Record<string, EmailTemplate>;
  botDetection: { challengePasswordPolicy: string; challengePasswordlessPolicy: string };
  breachedPassword: { enabled: boolean; method: string; shields: string[] };
  mfaPolicies: string[];
  action: { name: string; code: string; runtime: string; bindingName: string };
  theme: Theme;
  customText: Record<string, CustomText>;
  hooks: TenantHooks;
  /**
   * Passkeys on Khipu's own pages (khipu-private#309, ADR-0014). The domain must already exist:
   * this script never creates it. `relyingPartyId` is stored ON the custom domain
   * (`relying_party_identifier`), see ./plan.ts.
   */
  passkeys: {
    customDomain: string;
    relyingPartyId: string;
    databaseConnection: string;
    /** Origins (scheme and host, no path) Khipu's pages are served from. */
    webOrigins: string[];
  };
}

/**
 * One request against the Management API. A plan is a list of these, in the order
 * they must run. An `undefined` id means "the one an earlier step created": the
 * executor fills it from that step's response.
 */
export type Change =
  | { kind: "tenant"; field: "friendly_name"; from: string | undefined; to: string }
  | { kind: "connection"; op: "create"; body: Record<string, unknown>; clients: string[] }
  | { kind: "connection"; op: "enable-clients"; id: string; clients: string[] }
  | { kind: "connection"; op: "update-options"; id: string; options: Record<string, unknown>; fields: string[] }
  | { kind: "email-provider"; op: "create" | "update"; body: Record<string, unknown> }
  | { kind: "email-template"; op: "create" | "update"; name: string; body: Record<string, unknown>; fields: string[] }
  | { kind: "client"; id: string; field: "grant_types" | "web_origins" | "allowed_origins"; from: string[]; to: string[] }
  | { kind: "custom-domain"; id: string; domain: string; from: string | undefined; to: string }
  | { kind: "database-connection"; id: string; name: string; options: Record<string, unknown>; fields: string[] }
  | { kind: "bot-detection"; patch: Record<string, string>; from: Record<string, string> }
  | { kind: "breached-password"; patch: Record<string, unknown>; from: boolean }
  | { kind: "action"; op: "create" | "update"; id: string | undefined; name: string; code: string; runtime: string }
  | { kind: "action"; op: "deploy"; id: string | undefined }
  | { kind: "bindings"; bindings: { actionId: string | undefined; displayName: string }[] }
  | { kind: "mfa-policy"; from: string[]; to: string[] }
  | { kind: "theme"; op: "create" | "update"; id: string | undefined; body: Theme; fields: string[] }
  | { kind: "custom-text"; prompt: string; language: string; body: CustomText; fields: string[] };

export type Plan = Change[];
