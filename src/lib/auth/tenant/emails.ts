/**
 * The emails Khipu sends, in Khipu's voice. khipu-private#311, spec khipu-private#303 § Email sender.
 *
 * WHO READS THESE. Someone opening Khipu for the first time, often on a phone,
 * wondering whether the message is real. So each email says, in this order: what
 * it is, the one thing to do (the link or the code), how long it lasts, and what
 * to do if it was not them. No "authenticate", no "credentials", no exclamation.
 *
 * WHERE EACH LIVES. Auth0 keeps the sign-up verification and the password reset
 * as email TEMPLATES (`/email-templates/verify_email`, `.../reset_email`). The
 * passwordless code has no template of its own: its body is the `template` option
 * of the passwordless email CONNECTION, so it is applied there (see desired.ts).
 *
 * LIQUID VARIABLES are Auth0's, kept as it provides them: `{{ url }}` and
 * `{{ user.email }}` for the templates, `{{ code }}` for the passwordless body,
 * `{{ application.name }}` in all. Source:
 * https://auth0.com/docs/customize/email/email-templates (variables) and
 * https://auth0.com/docs/customize/email/email-template-descriptions.
 *
 * Imports nothing: data, so a test can read the declaration without a network.
 */
import type { EmailTemplate } from "./types";

/** The sender every email carries once Resend is set up: an address on a domain the operator has verified, not Auth0's. Never defaulted, see desired.ts. */
export const senderFor = (address: string) => `Khipu <${address}>`;

/** Auth0's own sender, used only while no provider has been given a key: it is for testing, and says so. */
export const AUTH0_TEST_SENDER = "{{ application.name }} <root@auth0.com>";

/** How long a verification link lives: five days, Auth0's own default, said in the email. */
export const VERIFY_LIFETIME_SECONDS = 432000;
/** A password-reset link lives one hour: it is a key to the account, so it should not sit in an inbox. */
export const RESET_LIFETIME_SECONDS = 3600;
/** A sign-in code lives five minutes, matching `totp.time_step` on the connection. */
export const CODE_LIFETIME_SECONDS = 300;

const page = (inner: string) =>
  `<html><body style="font-family: sans-serif; color: #1a1a1a; max-width: 480px;">${inner}</body></html>`;

const ignore = "<p>If this was not you, you can ignore this email. Nothing changes until someone uses it.</p>";

const button = (label: string) =>
  `<p><a href="{{ url }}" style="background:#1a1a1a;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none;">${label}</a></p>` +
  `<p>If the button does not work, copy this address into your browser:<br>{{ url }}</p>`;

export const VERIFY_EMAIL_SUBJECT = "Confirm your email for Khipu";
export const VERIFY_EMAIL_BODY = page(
  "<p>Hello,</p>" +
    "<p>Someone used <strong>{{ user.email }}</strong> to create a Khipu account. " +
    "Press the button to confirm that this address is yours.</p>" +
    button("Confirm my email") +
    "<p>The link works for 5 days.</p>" +
    ignore,
);

export const RESET_EMAIL_SUBJECT = "Choose a new Khipu password";
export const RESET_EMAIL_BODY = page(
  "<p>Hello,</p>" +
    "<p>Someone asked to choose a new password for the Khipu account of <strong>{{ user.email }}</strong>. " +
    "Press the button to choose one.</p>" +
    button("Choose a new password") +
    "<p>The link works for 1 hour, and only once.</p>" +
    "<p>If this was not you, you can ignore this email. Your current password still works.</p>",
);

export const CODE_EMAIL_SUBJECT = "Your Khipu sign-in code";
export const CODE_EMAIL_BODY = page(
  "<p>Hello,</p>" +
    "<p>This is your code to sign in to Khipu. Type it on the page you just left:</p>" +
    '<p style="font-size:28px;letter-spacing:4px;"><strong>{{ code }}</strong></p>' +
    "<p>It works once, for 5 minutes.</p>" +
    ignore +
    "<p>Never share this code with anyone. Khipu will never ask you for it.</p>",
);

/** The two Auth0 templates Khipu owns, by Management API name; `from` is filled in by the declaration. */
export function emailTemplates(from: string): Record<string, EmailTemplate> {
  return {
    verify_email: { body: VERIFY_EMAIL_BODY, subject: VERIFY_EMAIL_SUBJECT, from, syntax: "liquid", urlLifetimeInSeconds: VERIFY_LIFETIME_SECONDS },
    reset_email: { body: RESET_EMAIL_BODY, subject: RESET_EMAIL_SUBJECT, from, syntax: "liquid", urlLifetimeInSeconds: RESET_LIFETIME_SECONDS },
  };
}
