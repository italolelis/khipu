# Auth0 custom login and registration — primary-source research

What this is: a fact-finding pass for whether Khipu can have its OWN login page
and its OWN registration page while keeping Auth0 as the account backend, and
what each route costs. It answers the questions below and then separates a
recommendation from the findings. It designs nothing and changes no code.

Researched 2026-10-11. Every claim carries the URL it came from. Auth0 docs
pages were read in their raw `.md` form (append `.md` to any docs URL). The SDK
was read two ways: the GitHub repository's `README.md` and `EXAMPLES.md` on
`main` (fetched 2026-10-11), and the INSTALLED source in `node_modules`, which
is `@auth0/nextjs-auth0` **4.25.0** (the version `package.json` pins). Auth0
docs pages stamp no last-updated date; the fetch date is the only date available.
No tenant, plan or secret was consulted.

**Bottom line.** Khipu cannot render its own username/password form on its own
domain AND keep Auth0's hosted security posture. Four things are possible:

1. **Universal Login with branding and page templates** — what Khipu already has
   (`scripts/auth0-branding.ts`). The page is Auth0's, restyled. Page templates
   need a custom domain.
2. **ACUL** — Khipu's own React or vanilla-JS screens, served by Auth0 from a CDN
   on the Auth0 custom domain. This is the only option that makes login AND
   signup look fully like Khipu while Auth0 still runs the authentication state
   machine. It needs a custom domain; its plan requirement and GA status could
   not be confirmed from a primary source.
3. **Khipu-owned entry pages that redirect into Universal Login** — `/login` and
   `/signup` are Khipu pages whose buttons go to `/auth/login` and
   `/auth/login?screen_hint=signup`. Works today with SDK 4.25.0 and no plan
   change. The credential form is still Auth0's.
4. **Embedded login** (password typed into Khipu) — possible only by leaving the
   SDK: Auth0 says to use it only from "highly-trusted applications that cannot
   do redirects". The SDK has no password form. It does ship headless
   passwordless and passkey clients, which are embedded flows with no password.

Registration can be gated at three independent levels (connection, Action,
Management API), covered in section 3.

## Confidence convention

- **VERIFIED** — a primary source (Auth0 docs, Auth0's API reference or OpenAPI
  spec, the SDK's own repository or installed source, an RFC) states it directly.
- **UNCLEAR** — the primary source is silent or ambiguous; the absence is the
  finding and is recorded rather than guessed.
- **SECONDARY** — only non-primary material (a blog post, a search snippet, a
  support-centre article) was found. Called out every time.

---

## 0. Where Khipu stands today

Read from the repo, not from Auth0:

- `package.json` pins `@auth0/nextjs-auth0` `^4.25.0`; 4.25.0 is installed.
- `src/proxy.ts` mounts the SDK's routes and sends a session-less visitor to
  `/auth/login?returnTo=…`. It is explicitly "not the authorisation boundary".
  `/live`, `/ready` and `/api/*` skip it. Anything new that must be reachable
  while signed out (a `/login` or `/signup` page) has to be exempted there, as a
  literal, because the file's own comment warns against widening by prefix.
- `src/lib/auth/current.ts` resolves `session.user.sub` to Khipu's surrogate
  user id and **creates the user row on first sight**. So today any Auth0 account
  that signs in becomes a Khipu user with an empty dashboard; ROADMAP § 3.5 names
  this ("Registration and onboarding").
- `src/lib/auth/management.ts` already uses a deliberately tiny machine-to-machine
  client (`read:users`, `update:users`) and the database connection name
  (`AUTH0_DB_CONNECTION`, default `Username-Password-Authentication`).
- `scripts/auth0-branding.ts` already restyles Universal Login from
  `globals.css`, with a temporary setup client that is deleted afterwards.
- ADR-0010: Auth0 is the root of trust only when all three `AUTH0_*` variables
  are set; otherwise self-hosted mode, one user, no login at all. **Any option
  below must leave that mode untouched**, and the Khipu-owned pages must not
  exist (or must redirect to `/`) when `authEnabled` is false.
- Issue khipu-private#126 ("An invitation you can send, and accept once") scopes the invitation
  to a Household Grant between existing Members and says plainly: "The invitee must
  already be a Member. Making an invitation survive a sign-up round-trip is real
  work for a flow used twice; if Khipu ever has strangers in it, revisit." That is
  a different question from who may register, and section 3 keeps them apart.

---

## 1. Universal Login customization today

### 1.1 Page templates and branding

**VERIFIED.** https://auth0.com/docs/customize/login-pages/universal-login/customize-templates.md
(fetched 2026-10-11):

- "To use customized page templates, you must configure a Custom Domain for your
  tenant." Templates can only be updated through the Management API.
- The language is Liquid. Every template must include the `auth0:widget` and
  `auth0:head` tags. The template controls what surrounds the widget; the form
  fields inside it are Auth0's.
- Auth0 warns that the HTML structure and CSS class names of the pages "change"
  and that customizations relying on them will break. (Wording summarised from
  the fetched page; the page makes both warnings.)

Branding (colours, logo, fonts) is the Branding API, which is what
`scripts/auth0-branding.ts` already drives. Prompt text is customisable per
prompt through the Management API (same page).

**Consequence:** with templates plus branding, the page can carry Khipu's colours
and surrounding layout, but the fields, their order and the widget markup are
Auth0's. It will look "like Khipu's cousin", not like a Khipu screen.

### 1.2 Signup and login prompt customization

**VERIFIED.** https://auth0.com/docs/customize/login-pages/universal-login/customize-signup-and-login-prompts.md:
a feature for tenants "with Custom Domain and Custom Page Template enabled" to add
custom content (static text, links, images) and data capture (extra form
elements) to the signup and login prompts. Extra fields are validated and stored
through Actions (page linked from the sitemap:
`.../customize-signup-and-login-prompts/use-actions-to-validate-and-store-end-user-data-gathered-by-signup-prompt`).
This is the lightest way to add, say, an invite-code field to signup.
**UNCLEAR:** the plan tier it needs; the page names only the two prerequisites.

### 1.3 Advanced Customizations for Universal Login (ACUL)

**What it is — VERIFIED.** https://auth0.com/docs/customize/login-pages/advanced-customizations.md
(fetched 2026-10-11): ACUL "lets you replace the hosted login UI with your own
React or Vanilla JS app while Auth0 still drives the authentication state
machine." Build time: your CI compiles the screens to static JS and CSS and
uploads them to cloud storage you own. Run time: Auth0 serves "a minimal host
page" whose tags point at your asset URLs; the browser checks Subresource
Integrity hashes and renders your UI. Auth0 lists passkeys, Bot Detection and MFA
as features you keep "without rebuilding your authentication logic".

**Requirements — VERIFIED.** Same page: a tenant "configured with Universal Login
and a custom domain". A First Party Application and a CDN with CI/CD are listed
on the getting-started page
(https://auth0.com/docs/customize/login-pages/advanced-customizations/getting-started.md).

**How a screen is switched on — VERIFIED.**
https://auth0.com/docs/customize/login-pages/advanced-customizations/configure/overview.md
and `.../configure/reference.md`: each screen has a rendering configuration set
through the Dashboard, the Auth0 Terraform provider
(`auth0_prompt_screen_renderer`), the Deploy CLI (`prompts` resource) or the
Management API: `PATCH /v2/prompts/{prompt}/screen/{screen}/rendering`, or
`PATCH /v2/prompts/rendering` in bulk. `rendering_mode` is `standard` (the default
Universal Login UI) or ACUL. Screens are therefore opted in one at a time, so a
half-converted tenant is legal: custom login, default everything else.

**Which screens — VERIFIED.** The SDK reference at
https://auth0.com/docs/libraries/acul/js-sdk/Screens.md lists screen classes
including: `Login`, `LoginId`, `LoginPassword`, `LoginEmailVerification`,
`LoginPasswordlessEmailCode`, `LoginPasswordlessSmsOtp`; `Signup`, `SignupId`,
`SignupPassword`; `ResetPassword`, `ResetPasswordEmail`, `ResetPasswordRequest`,
`ResetPasswordSuccess`, `ResetPasswordError` and `ResetPasswordMfa*Challenge`
variants; `EmailVerificationResult`; a long list of `Mfa*` screens (OTP, SMS,
email, push, voice, WebAuthn platform and roaming, recovery code, enrolment
variants); `PasskeyEnrollment`; `OrganizationPicker`; `AcceptInvitation`;
`Consent`; `Logout*`; device-code screens. The GitHub README of
`auth0/universal-login` (`packages/auth0-acul-js`), fetched 2026-10-11 and a
secondary summary of it, counts 77 screens. Login, signup, reset password, MFA
and verify email are all covered; that list is as good as a screen inventory gets.

**GA, Early Access or plan — NOT CONFIRMED.** This is the point to flag:

- The docs page body (fetched raw 2026-10-11) carries no Early Access banner and
  names no plan.
- A web-search snippet describing the same page said "Early Access" and "requires
  an Enterprise Auth0 plan". **SECONDARY**: I could not find those words in the
  raw page and do not treat them as verified.
- Auth0's own blog post (https://auth0.com/blog/advanced-customizations-universal-login/,
  **blog**, dated 2026-02-19) describes it as available, with the Auth0 CLI,
  Terraform and Deploy CLI support; it does not settle the plan.
- The Management API OpenAPI spec marks lifecycle per field (`x-release-lifecycle:
  EA` / `GA`) — see 3.1 — but I did not locate such a marker for the rendering
  endpoints.

The owner must read their own tenant's plan page or ask Auth0. Listed in section 6.

### 1.4 Custom domains

**VERIFIED.** https://auth0.com/docs/customize/custom-domains.md (fetched
2026-10-11):

- Users see the branded host (the page's example is `login.YOUR_DOMAIN.com`)
  instead of the tenant's `*.auth0.com` host.
- "To set up a free custom domain, Auth0 tenants must have a valid credit card on
  file for verification purposes and fraud prevention. The credit card will not be
  charged." The word "free" is the page's. It does not say which plans.
- Auth0-managed certificates (CNAME verified, Auth0 renews) or self-managed
  certificates behind your reverse proxy. The page states self-managed
  certificates require an Enterprise subscription.
- Creating one invalidates existing sessions (users sign in again), and Auth0
  gives no static list of IP addresses.
- The domain must be one Khipu's owner controls DNS for. A subdomain of the domain
  Khipu itself is served from (for example a `login.` host beside the app host) is
  what Auth0 recommends for cookie reasons (1.5, section 2.2).

### 1.5 Can login and signup then look fully like Khipu?

Only through ACUL. Page templates and prompt customization leave the widget
Auth0's. ACUL gives full control of markup, components and CSS, and Auth0 keeps the
state machine, so password rules, MFA, attack protection and email verification
behave as in standard Universal Login. The cost is that the screens become a
second front-end project: a build, a CDN, a deploy workflow and a screen for every
state Khipu wants to own (an unconverted screen falls back to the default, so the
look is split until all the screens a user can reach are done).

---

## 2. Embedded login

### 2.1 Resource Owner Password Grant

**VERIFIED.**

- https://auth0.com/docs/api/authentication/resource-owner-password-flow/get-token.md:
  "This flow should only be used from highly-trusted applications that **cannot do
  redirects**. If you can use redirect-based flows from your app, we recommend
  using the Authorization Code Flow instead." A request can return `mfa_required`
  with an `mfa_token`. A realm-aware variant uses
  `http://auth0.com/oauth/grant-type/password-realm` plus `realm`, which maps to a
  connection.
- https://auth0.com/docs/get-started/authentication-and-authorization-flow/resource-owner-password-flow/call-your-api-using-resource-owner-password-flow.md:
  enablement is per application: the **Password** grant type must be switched on
  for it; the application must have an allowed callback URL; a connection that
  authenticates by username and password is required. Auth0 states that because
  the application handles the password, it "must not be used by third-party
  clients".
- https://auth0.com/docs/authenticate/login/universal-vs-embedded-login.md: Auth0
  names Universal Login "the default for primary sign-in, sign-up, and password
  reset", and gives, as the reason, that hosted-login security updates are
  delivered transparently whereas embedded login makes you "choose when to roll
  updates out".

Khipu is a regular web app that CAN do redirects, so by Auth0's own wording it
falls outside the grant's stated use.

### 2.2 Cross-origin authentication

**VERIFIED.** https://auth0.com/docs/authenticate/login/cross-origin-authentication.md:
this flow applies when an embedded form (Lock or a custom form) submits credentials
to the Auth0 domain, and it relies on third-party cookies for its checks. Firefox,
Safari and Chromium restrict those cookies, so it "may fail in those browsers".
For production, "use the same top-level domain for your application and Auth0
tenant" (app at `example.com`, custom domain at `login.example.com`) and Auth0
recommends a custom domain as a security best practice. The page offers a
cross-origin verification page only for testing. The same page says it covers only
username-and-password directories, and that it can coexist with Universal Login in
one app (for example for an embedded step-up).

Note it targets a browser form posting to Auth0 (Lock, auth0.js), which is not a
flow `@auth0/nextjs-auth0` v4 implements (see 2.7). **UNCLEAR:** I did not locate
a statement about MFA limits under cross-origin authentication on that page.

### 2.3 Signup, password reset, email verification

- **Signup: VERIFIED.** `POST /dbconnections/signup` "creates a new user" in a
  database connection (https://auth0.com/docs/api/authentication/signup/create-a-new-user.md).
  Body fields include `client_id`, `email`, `password`, `connection`. A support
  article (**SECONDARY**, Auth0 Support Center, "Updated Feb 20, 2026":
  https://support.auth0.com/center/s/article/Disable-Signups-at-Connection-Level)
  says disabling signups blocks Universal Login, `/dbconnections/signup` and Lock,
  but not Management API user creation.
- **Password reset: VERIFIED.** https://auth0.com/docs/authenticate/database-connections/password-change.md:
  `POST /dbconnections/change_password` triggers the emailed link, which is
  single-use; only the newest link is valid; a reset expires the user's session.
  A Management API password-change ticket produces the same URL without an email,
  and Auth0 notes that this shifts identity verification to the caller. The
  ticket endpoint
  (https://auth0.com/docs/api/management/v2/tickets/post-password-change.md)
  needs `create:user_tickets`, defaults `ttl_sec` to 432000 (5 days), and states it
  "does not verify the given user's identity".
- **Email verification: VERIFIED in part.** The Management API create-user call
  (https://auth0.com/docs/api/management/v2/users/post-users.md) takes
  `email_verified` and `verify_email`; unspecified, a verification email is sent.
  `POST /api/v2/tickets/email-verification` exists
  (https://auth0.com/docs/api/management/v2/tickets/post-email-verification.md);
  its scope and parameters were not extracted. Under embedded login the
  verification link lands on an Auth0 page unless an ACUL `EmailVerificationResult`
  screen is configured. **UNCLEAR:** the exact post-verification redirect for a
  custom-form signup.

### 2.4 MFA under embedded login

**VERIFIED.** https://auth0.com/docs/secure/multi-factor-authentication/authenticate-using-ropg-flow-with-mfa.md:
`/oauth/token` returns `mfa_required` and an `mfa_token`; the app lists
authenticators (`/mfa/authenticators`), enrols one through the MFA associate
endpoint if none exist, challenges, then calls `/oauth/token` again. The page says
a one-time password expires after 5 minutes and that failed validation attempts are
limited to 10 attempts refilling at 1 per 6 minutes. The page marks **customizable
MFA with the password grant as Early Access**, requiring acceptance of the Okta
Master Subscription Agreement. So embedded login makes Khipu build and own the MFA
UI for every factor it wants to support, on an Early Access API.
The installed SDK has an `auth0.mfa` server client with `getAuthenticators`,
`challenge`, `verify` and `associate` (`dist/server/mfa/server-mfa-client.d.ts`,
4.25.0), but these take an `mfa_token` from an `MfaRequiredError`; they extend a
session's step-up, they do not create a password session.

### 2.5 Attack protection under embedded login

- **Brute-force: VERIFIED, with a duty.**
  https://auth0.com/docs/secure/attack-protection/brute-force-protection.md: for the
  password grant "you must configure your application to send the user's IP address
  using the `auth0-forwarded-for` header"; the API reference
  (resource-owner-password-flow page above) repeats it. Without it Auth0 sees the
  server's address for every user, so protection keys on the wrong thing.
  The ROPG overview page adds that "some attack protection features may fail".
- **Bot detection: VERIFIED.** https://auth0.com/docs/secure/attack-protection/bot-detection.md:
  "Bot Detection Response such as CAPTCHA requires an interactive flow and
  therefore is not supported" for the password grant; on `requires_verification`
  the app "must trigger a web-based login flow". So a challenge, once needed, sends
  the user to the hosted page anyway.
- **Breached passwords: VERIFIED in part.**
  https://auth0.com/docs/secure/attack-protection/breached-password-detection.md
  covers signup and login in general and lists plans: "B2B / B2C Professional and
  Enterprise" for Breached Password Protection. Whether it applies identically to
  a custom form posting to `/dbconnections/signup` was not stated on the page.
- **Universal Login:** these three protections are the defaults the pages are built
  around; bot detection is "supported by default" there (bot-detection page above).

### 2.6 Rate limits

**VERIFIED**, Free subscription type
(https://auth0.com/docs/troubleshoot/customer-support/operational-policies/rate-limit-policy/rate-limit-configurations/free-public.md):
`/dbconnections/change_password` burst 10, sustained 1 per minute, per IP and email;
`/passwordless/start` 50 per hour per IP; `/oauth/token` 30 per second, any
request; `/usernamepassword/login` and `co/authenticate` 5 per second, any request.
The page set also has separate tables for Essentials/Professional and Enterprise.
**UNCLEAR:** a row for `/dbconnections/signup` did not appear in the Free table I
extracted. The key embedded-login risk is the "any request" limit: it is tenant-wide
and the server-side grant routes all end users' logins through Khipu's one IP.
Auth0 adds that a single end-user action "typically initiates multiple requests"
(https://auth0.com/docs/troubleshoot/customer-support/operational-policies/rate-limit-policy/authentication-api-endpoint-rate-limits.md).

### 2.7 What `@auth0/nextjs-auth0` v4 supports

**VERIFIED** against the installed 4.25.0 source and the repo's README (fetched
2026-10-11, https://github.com/auth0/nextjs-auth0/blob/main/README.md):

- Redirect-based login is the core: `/auth/login`, `/auth/callback`,
  `/auth/logout`, `/auth/profile`, `/auth/access-token`, `/auth/backchannel-logout`
  and `/auth/connect`. The v4 migration guide
  (https://github.com/auth0/nextjs-auth0/blob/main/V4_MIGRATION_GUIDE.md) describes
  routes handled "automatically by the middleware" and documents no embedded
  username/password flow.
- It also exposes, in the same version, **headless clients**: `auth0.mfa`
  (`/auth/mfa/*`), `auth0.passwordless` (`/auth/passwordless/start|verify` for
  email OTP, SMS OTP and magic link; plus `/auth/passwordless/otp/challenge|token`
  for database connections with `email_otp` or `phone_otp`) and `auth0.passkey`
  (`/auth/passkey/register|challenge|get-token`). `passkey.signup()` and
  `passkey.login()` create and open a session with no password and no redirect.
  `EXAMPLES.md` notes that passwordless OTP on database connections "is currently in
  **Early Access (EA)**" and needs the Auth0 account team to enable it; magic links
  need the `allow_magiclink_verify_without_session` tenant flag; passkeys need the
  passkey `rpId`, which is the custom domain if one is configured.
- There is **no** password-grant helper in the SDK. A custom form that takes a
  password would call `/oauth/token` itself and then hand the tokens to the SDK's
  session store, which has no public entry for that. **UNCLEAR** whether any public
  API would allow it; the installed `auth-client.js` defines grant-type constants
  for passkey, passwordless OTP and custom token exchange only.

So the SDK's embedded surface is passwordless and passkeys. That is a real option
for a Khipu-owned form with no password to store — see section 5.

---

## 3. Registration controls

### 3.1 Disabling public signup

- **Connection level: VERIFIED, EA.** The Management API schema for a connection
  has `signup_behavior` with values `allow` and `block`, "Specifies the signup
  behavior for password authentication", and the OpenAPI spec marks the field
  `x-release-lifecycle: EA`
  (https://auth0.com/docs/api/management/v2/connections/patch-connections-by-id.md,
  raw spec read 2026-10-11). The Dashboard "Disable Sign Ups" toggle is described in
  the **SECONDARY** support article above (blocks Universal Login,
  `/dbconnections/signup` and Lock; Management API creation still works). I did
  not find the toggle on a docs page. **UNCLEAR** whether the `signup_behavior`
  field and the older toggle are the same setting.
- **Application level: SECONDARY.** The search results include a support article
  "Disable Sign-ups for a Specific Application"
  (https://support.auth0.com/center/s/article/disable-sign-ups-for-a-specific-application);
  not read.

### 3.2 Invitations

Two Auth0 mechanisms, with different fit:

- **Organizations invitations: VERIFIED.**
  https://auth0.com/docs/manage-users/organizations/configure-organizations/send-membership-invitations.md:
  `POST https://{yourDomain}/api/v2/organizations/ORG_ID/invitations`, with
  `inviter` (name, max 300 characters), `invitee` (email), `client_id`,
  `connection_id`, `ttl_sec` (default 604800 seconds, 7 days; maximum 2592000, 30
  days), optional `roles`, and `send_invitation_email`. It "requires a default
  login route" to build the URL, and the invitee "must log in or create an account
  with the email address to which the invitation was sent"
  (https://auth0.com/docs/manage-users/organizations/configure-organizations/invite-members).
  The route in the app "must accept the invitation and organization parameters"
  and pass both to `/authorize`. Auth0 sends email only unless you take just the
  URL. **Fit for Khipu: poor.** It introduces Organizations (a B2B construct) for a
  tenant unit Khipu defines as "one person, one tenant" (docs/concepts/multi-tenancy.md), and
  Organization Roles are Early Access (same page).
- **Management API user creation plus password-change ticket: VERIFIED.**
  https://auth0.com/docs/customize/email/send-email-invitations-for-application-signup.md
  documents this as the pattern for "restricting sign-ups or creating accounts in
  bulk": an administrator creates the user (`POST /api/v2/users`, scope
  `create:users`, `connection` required), generates a password-change ticket
  (`create:user_tickets`), and sends the link; the user sets a password and signs
  in. Khipu's M2M client today holds `read:users` and `update:users` only, so this
  would widen it by two scopes; ADR-0010 and the file's own comment treat that as
  a deliberate trade, not an oversight.

### 3.3 Pre-registration Actions

**VERIFIED.** https://auth0.com/docs/customize/actions/explore-triggers/pre-user-registration.md
(and the API object page
https://auth0.com/docs/actions/reference/pre-user-registration/pre-user-registration-api-object):

- The trigger runs "when a user attempts to register through a Database or
  Passwordless connection, before the user is created", synchronously.
- `api.access.deny(reason, userMessage)` stops the signup; `reason` goes to the
  tenant logs, `userMessage` to the user. The event carries `event.user.email`,
  geo-IP, language and security-context fingerprints.
- It cannot add metadata to passwordless users.
- **UNCLEAR:** whether it also runs for users created through the Management API,
  and whether it covers social signups; the page is silent on both.

An allowlist (email or domain) is a ten-line Action; an invite code needs a way to
hand the Action a value, either a custom signup field (1.2) or ACUL's custom form
(which the blog post above uses as its example for capturing terms acceptance).
An Action cannot call back into Khipu's database without an HTTP call to Khipu, so
a Khipu-held invitation table would need an authenticated endpoint for the Action
to read. That coupling has a cost: if Khipu is down, nobody can register.

### 3.4 Email verification

Covered in 2.3. For gating, the useful point is that Khipu can refuse to treat an
account as a Member until the ID token's `email_verified` claim is true. This is a
Khipu-side check in `userIdForAuth0Sub`, not an Auth0 setting; whether the claim is
present depends on the application's scopes (`email`), not read here.

### 3.5 Mapping to Khipu's needs

| Khipu need | Control | Notes |
|---|---|---|
| **Open signup** | Leave `signup_behavior` as `allow`; optionally a Pre-registration Action for domain/geo deny; require verified email | Today's behaviour, plus the ROADMAP § 3.5 gap: a new user lands on an empty dashboard. Open signup also exposes `/dbconnections/signup` to the internet, so breached-password and bot detection matter (2.5). |
| **Invite-only** | `signup_behavior: block` (EA) or the Dashboard toggle, plus Management API user creation and a password-change ticket | The only mechanism that makes "no invite, no account" true at the identity provider rather than in Khipu. Needs two extra scopes on the M2M client. |
| **Approval** | Allow signup but hold the Khipu user in a "pending" state until the owner approves; or a pre-registration Action reading an allowlist the owner edits | Cheapest first cut is Khipu-side: `userIdForAuth0Sub` creates the row as pending and `currentUserId` refuses until approved. Auth0 holds an account Khipu will not serve, which is harmless but it is a real account. |
| **khipu-private#126 Household invitation** | None needed from Auth0 | khipu-private#126's invitee "must already be a Member". It is a Khipu-side one-time code between two existing accounts. Do not model it as an Auth0 invitation unless Khipu decides strangers may join through it; then it is the same mechanism as invite-only above, and khipu-private#126's own note ("if Khipu ever has strangers in it, revisit") applies. |

---

## 4. Fit with `@auth0/nextjs-auth0` v4 in this app

### 4.1 Landing on the signup screen

**VERIFIED.** README (https://github.com/auth0/nextjs-auth0/blob/main/README.md,
line "`<a href="/auth/login?screen_hint=signup">Sign up</a>`") and EXAMPLES.md §
"Showing the signup screen": a link to `/auth/login?screen_hint=signup`, or a static
`authorizationParameters: { screen_hint: "signup" }` on the client. EXAMPLES.md
§ "Pre-filling the login field" shows
`auth0.startInteractiveLogin({ authorizationParameters: { login_hint: "…" } })`.

**VERIFIED in source.** In the installed 4.25.0, `handleLogin` in
`dist/server/auth-client.js` copies every query parameter of `/auth/login` into
`authorizationParameters`, except `returnTo` (kept in transaction state) and
`challengeMode`, validates `max_age`, and calls `startInteractiveLogin`. So
`screen_hint`, `login_hint`, `prompt`, `organization` and `invitation` pass
through to Auth0's `/authorize` without Khipu code. The flip side: **any visitor
can append any `/authorize` parameter to `/auth/login`**. That is the SDK's
documented behaviour, harmless for the standard ones, but it means a Khipu-owned
`/signup` page that wants a fixed set should call `startInteractiveLogin` itself
in a route handler, not link to the open endpoint.

**UNCLEAR from Auth0 docs:** that `screen_hint=signup` is honoured is stated by the
SDK's docs; the fetched Auth0 pages did not independently state it, and the
`/authorize` reference was not read. Do not rely on it until checked against
https://auth0.com/docs/api/authentication/authorization-code-flow/authorize-application.
When signups are blocked, **UNCLEAR** what the signup screen shows.

### 4.2 Khipu owns `/login` and `/signup` as entry pages

Two ways, with different consequences:

1. **Leave the SDK's routes and add pages.** Khipu pages at `/login` and `/signup`
   (a `Page` with `title`, which means adding them to `TITLE_ROUTES` per AGENTS.md
   § Every page opens with its figure), each a button into `/auth/login` or
   `/auth/login?screen_hint=signup&returnTo=…`. `src/proxy.ts` must exempt both as
   literals, and its redirect for a session-less visitor would go to `/login`
   instead of `/auth/login`. No SDK change.
2. **Move the SDK's login route.** The `routes.login` option exists
   (EXAMPLES.md § Custom routes). The SDK's own warning: if you customise the
   login URL you must set `NEXT_PUBLIC_LOGIN_ROUTE` for `withPageAuthRequired`. This
   makes the SDK's handler answer on `/login` and leaves no place for a Khipu page
   there, so it solves a different problem (a prettier URL) and conflicts with the
   goal. Not recommended.

The user still reaches Auth0's host after the click, so the visible journey is
Khipu page → Auth0 page → Khipu. With a custom domain that second hop stays on
the owner's domain. With ACUL it also looks like Khipu.

### 4.3 What `startInteractiveLogin` and `authorizationParameters` allow

**VERIFIED** in `dist/server/client.d.ts` and `auth-client.d.ts` (4.25.0):
`startInteractiveLogin(options?: StartInteractiveLoginOptions)` returns a
`NextResponse` redirect, takes `returnTo` and `authorizationParameters`, and
writes the transaction cookie; it is callable from a route handler or server
action. The README's v4 note says `authParams` was renamed `authorizationParameters`.
EXAMPLES.md also documents `audience`, `scope`, `login_hint`, `screen_hint` and
experiment parameters as ordinary members. It is also the point where Khipu could
add a server-side allowlist of accepted parameters.

### 4.4 Flow changes if signup is gated

If sign-up is blocked or invite-only, `userIdForAuth0Sub` still creates a Khipu
user for any Auth0 `sub` that arrives. Closing registration at Auth0 therefore does
not on its own close it at Khipu if another connection (a social login, an
enterprise connection) is enabled for the application. **The gate has to sit in
`userIdForAuth0Sub` too** — a check that a user row, or an invitation, exists —
because the proxy and the session are not the authorisation boundary by design.

---

## 5. Comparison

Plan columns reflect only what the sources above state; "not confirmed" means the
page named no plan.

| Option | Security | Effort | Plan / cost | Look-and-feel | MFA | Maintenance |
|---|---|---|---|---|---|---|
| **A. Branding only** (today) | Auth0 hosts the form and updates it | None, exists | Branding API; no custom domain required for branding | Auth0 page in Khipu colours | Auth0's hosted screens | Re-run `auth0:branding` |
| **B. Custom domain + page template** | Same as A; adds first-party cookie domain | Low: DNS, a Liquid template | Custom domain "free" with a card on file; self-managed certs Enterprise; template plan not stated | Khipu frame around Auth0's widget; fields are Auth0's | Hosted | Template can break on Auth0 HTML changes (1.1) |
| **C. Khipu `/login` and `/signup` entry pages into Universal Login** | Same as A or B | Low: two pages, proxy exemption, tests | None beyond A or B | Khipu pages for the entry; credentials still on Auth0's page | Hosted | Small; track SDK parameter handling |
| **D. ACUL** | Auth0 state machine, Bot Detection, MFA, passkeys retained; Khipu's JS runs on the login page, so a supply-chain mistake there reaches credentials; SRI hashes mitigate | High: second front-end build, CDN, CI, a screen per state | Custom domain required; plan and GA status **not confirmed** | Full | All Auth0 factors, rendered by Khipu's screens | A UI to keep in step with Auth0 screen changes |
| **E. Embedded: password grant / `/dbconnections/signup`** | Auth0 says avoid where redirects work; Khipu's server sees every password; MFA on EA API; CAPTCHA unsupported; IP header duty; tenant-wide `/oauth/token` limit | High, plus SDK has no password helper | Breached-password detection needs Professional or Enterprise | Full | Khipu builds each factor | Highest; Khipu owns login security |
| **F. Embedded passwordless / passkey (SDK headless clients)** | No password stored or sent; passkey phishing-resistant; EA for DB passwordless OTP | Medium: Khipu form, SDK routes already exist | Passwordless connections and passkey setup; DB OTP needs Auth0 to enable it | Full for the form | Passkey is its own factor; MFA via `auth0.mfa` | Medium; EA features can change |

---

## 6. Recommendation (separate from the findings above)

1. **Do C now, behind `authEnabled`.** It is the only option that needs no plan, no
   new credential and no change in Auth0's security posture, and it makes Khipu own
   the front door and the "create account" wording. Call `startInteractiveLogin`
   from a route handler for `/signup` so Khipu fixes the parameter set. Ship
   alongside whatever closes the gate (next point), not before.
2. **Decide who may register before deciding how the page looks.** The real gap in
   ROADMAP § 3.5 is that anyone Auth0 admits becomes a Khipu user. Add a gate in
   `userIdForAuth0Sub` regardless of what Auth0 does, because the proxy is not the
   boundary and a second connection would bypass an Auth0-only block. For a
   household-sized, self-hosted-first app the smallest honest gate is **invite-only
   or owner-approved**; open signup brings the attack surface of
   `/dbconnections/signup` for no stated user.
3. **Add a custom domain (B) if the owner has a domain to spare.** It is a
   prerequisite for page templates, for ACUL and for cookie-friendly embedded
   flows, costs a card on file by Auth0's page, and invalidates existing sessions
   once.
4. **Treat ACUL (D) as the next step only if "fully like Khipu" is a real
   requirement.** It is the one option that delivers it without taking over
   credential handling. Do not start before the owner confirms the plan and GA
   status; it is a second front-end to maintain.
5. **Do not build E.** Auth0 recommends against it where redirects work, the SDK has
   no support for it, MFA and CAPTCHA fall back to the hosted flow anyway, and it
   would put every user's password through Khipu's server. If an embedded form is
   ever wanted, F (passkeys or email OTP) gets the look without the password.
6. **Keep khipu-private#126 as written.** It is between existing Members and needs nothing from
   Auth0. Revisit only if strangers may join through an invitation.

## 7. Open questions only the owner can answer

- **Auth0 plan tier.** It decides ACUL availability (not confirmed above), breached
  password detection (Professional or Enterprise per the docs page), self-managed
  certificates (Enterprise) and the rate-limit table that applies.
- **Is ACUL available and enabled on this tenant?** Ask Auth0 or check the Dashboard
  under Universal Login; the docs pages did not settle EA versus GA.
- **Custom domain.** Does the owner have a domain and DNS access for a `login.`
  host, and is the credit-card-on-file condition acceptable? What domain is Khipu
  itself served from, given the same-top-level-domain advice in 2.2?
- **Who may register?** Open, invite-only or approval? How many people are
  expected (one household, a few friends, strangers)?
- **Which connections are enabled** on the Khipu application (database only, or
  social/enterprise too)? That decides whether an Auth0-side block is enough.
- **Is `signup_behavior` (EA) available, or only the Dashboard toggle?** Check in
  the tenant; the two may be the same setting.
- **Are passkeys or passwordless OTP wanted?** They enable F and are Early Access in
  part.
- **Is widening the M2M client acceptable** (`create:users`, `create:user_tickets`)
  for an invite-only flow, given `management.ts` keeps its scopes deliberately
  small?
