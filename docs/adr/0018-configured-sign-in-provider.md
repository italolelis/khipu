# 18. The configured sign-in provider is the root of trust

Date: 2026-11-08

Status: Accepted. Refines ADR-0010 and ADR-0014. Decisions settled in khipu-private#394;
configuration, sessions, routes and UI are delivered. Refined by ADR-0045: under OIDC,
`/api` accepts App Sessions beside Personal Access Tokens, and a sign-in with no
`auth_time` is never a recent one.

## Context

ADR-0010 makes Auth0 the root of trust for a signed-in reader and their Personal
Access Tokens. ADR-0014 puts credential screens in Khipu using Auth0's headless
clients. A self-hoster with an existing identity provider must therefore manage
an Auth0 tenant too, or run with no sign-in. Neither uses the login and admission
policy they already maintain.

## Decision

**The configured Sign-in provider is the root of trust.** Configuration chooses
exactly one mode: Auth0, generic OIDC, or single-user when neither is configured.
Auth0 keeps its existing three-variable opt-in. Both providers configured is a
startup error; incomplete OIDC configuration names the missing variables rather
than falling back to single-user mode. Secret files win over environment secrets,
are trimmed, and fail closed when unreadable or empty, as with
`DATABASE_PASSWORD_FILE`.

**OIDC is a sign-in adapter, not a new authorization system.** It uses
`openid-client`, authorization code with S256 PKCE, state and nonce, and requests
`openid profile email`. Discovery is cached in-process. Signature, issuer,
audience, nonce and expiry are verified before a session is created. Downstream
code still receives a Scope without learning which provider answered.

**Identity is issuer plus subject, never email.** The key is
`oidc:<issuer>#<sub>` in the existing `auth0_sub` column; there is no schema
change. The issuer is the `iss` the provider signed, not `OIDC_ISSUER` as typed:
for an issuer that is a bare origin, "https://h" and "https://h/" both pass
discovery, and keyed on the typed one, editing that slash gave every reader a new,
empty user. An unseen key creates a user through `resolveOidcSignIn`, which keeps the
Auth0 path's known-subject and unconfirmed-email steps and drops its email join
and self-hosted adoption; the same key returns that user. Email and name are profile data, never lookup or
linking keys under OIDC. The claims are read from the ID token and, when it carries no
`email_verified`, from userinfo, whose access token is then dropped. False or
absent `email_verified` produces the existing unconfirmed-email state for unseen
identities; known identities sign in and
refresh their claims, matching Auth0. Switching an existing single-user or Auth0
install to OIDC creates a new, empty Khipu user. Existing data stays with its
original user; claiming or migrating that account is out of scope.

**Khipu owns the OIDC session.** Its cookie is JWE-encrypted with the configured
session secret, httpOnly, Secure and SameSite=Lax. It contains issuer, subject,
profile and the original authentication/session creation time, and no access,
refresh or ID token. Rolling and absolute limits match Khipu's Auth0 SDK limits
(the cookie is re-issued at most hourly, so the rolling limit holds within an
hour); expiry sends a navigation through the provider again, and a background
request (a poll, an RSC fetch) to Khipu's /login, which starts no login. Recent sign-in sends
`prompt=login` and `max_age=0`; the returned `auth_time` is the proof, falling
back to session creation only when it is absent after explicit login. Ordinary
login keeps the existing `max_age` so silent SSO cannot refresh an old proof.

**The same `/auth/login`, `/auth/callback` and `/auth/logout` paths serve OIDC.**
Safe `returnTo` validation is reused. Logout clears Khipu's cookie, then uses the
first available destination: discovered `end_session_endpoint` with
`post_logout_redirect_uri` and `client_id`, with no `id_token_hint`, configured `OIDC_LOGOUT_URL`,
or Khipu's sign-in page. Provider outages have a clear sign-in error page, and a
provider's refusal (`access_denied`, its client policy saying no) has its own,
which offers sign-out rather than a sign-in that would be refused again.

**ADR-0014's credential screens are an Auth0-mode feature.** OIDC shows one
"Sign in" button and `/signup` redirects to sign in. The provider owns passwords,
passkeys and second factors. Account settings link to it with "Managed by your
sign-in provider"; Khipu hides its sign-in methods, passkeys, email change and
second-step controls. The email shown is the session's claim, since the stored
copy is never refreshed. The display name stays Khipu's to edit: the provider's
name is read once, at the first sign-in, as Auth0's is. Personal Access Token management stays available. The
privacy page names the configured provider rather than Auth0, so it is rendered
per request instead of carrying the build's environment.

**Admission is the provider's client policy.** Khipu ignores `groups`; each
admitted subject gets their own user and data boundary. Under OIDC, `/api` and
MCP accept Personal Access Tokens only. Provider access tokens are not API
bearers. Auth0's existing bearer behavior and single-user mode remain unchanged.

## Considered options

- **Require Auth0 everywhere.** Rejected because it duplicates an existing
  self-hosted identity provider and adds a SaaS dependency.
- **Link OIDC users by email or interpret their groups.** Rejected because email
  is profile data and admission belongs to the provider; neither establishes
  the stable issuer-and-subject identity Khipu needs.
- **Store provider tokens and refresh them.** Rejected because Khipu needs
  identity only; an expired session can redirect through an active provider
  session without keeping those credentials.

## Consequences

A self-hoster can use a standards-compliant provider without an Auth0 tenant.
Authelia is the worked example, not a special protocol branch. Its lack of an
end-session endpoint requires the optional `/logout` URL for provider sign-out.

OIDC adds a session implementation and protocol tests against a fake issuer;
Auth0 and single-user suites must keep passing. Manual Authelia verification
covers login, logout, recent sign-in, separate users and client-policy refusal.
Back-channel and front-channel logout, refresh tokens, provider-issued API
bearers, account migration and renaming `auth0_sub` are outside this decision.
