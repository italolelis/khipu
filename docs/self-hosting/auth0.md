# Auth0

Three applications, and the split between them is the point.

| Application | client_id | Holds | Lifetime |
|---|---|---|---|
| **Khipu** (regular web) | `<app-client-id>` | The login flow. No Management API access at all. | permanent |
| **Khipu — Account Service** (M2M) | `<m2m-client-id>` | `read:users`, `update:users`. Nothing else. | permanent |
| **Khipu — Branding Setup** (M2M) | `<setup-client-id>` | Branding scopes, used once by a script. | **delete after use** |

**Why three and not one.** A single M2M credential with every scope is one
environment-variable leak away from someone creating connections, reading every
user and restyling the tenant. The running web app therefore holds the smallest
grant that lets it do its job — edit a profile — and the powerful one exists
only for as long as it takes a script to run. Convenience is not a reason to
widen a blast radius that is otherwise this easy to keep narrow.

> Client ids in this document are placeholders — read your own from the
> Auth0 dashboard. They are not secrets (a client id is public, and appears
> in the browser), but they identify a tenant, and documentation is the
> wrong place to pin one. Secrets never appear here at all.

## Two domains: `AUTH0_DOMAIN` and `AUTH0_CUSTOM_DOMAIN`

A tenant with a custom domain answers on two names, and Khipu needs each for
something different (khipu-private#323):

| Variable | Value | Used by |
|---|---|---|
| `AUTH0_DOMAIN` | the tenant's own, `<tenant>.eu.auth0.com` | the Management API (the Account page), the public API's signing keys, `npm run auth0:tenant` |
| `AUTH0_CUSTOM_DOMAIN` | the custom domain, `login.example.com` | sign-in: `/auth/login` redirects there |

**Sign-in needs the custom domain** because the passkey relying party is configured
on it and nowhere else (ADR-0014); pointed at the tenant's domain the passkey
challenge names the wrong relying party and the browser refuses it. **The
Management API needs the tenant's domain:** a token requested with the audience
`https://<custom>/api/v2/` is refused with `403 access_denied: Service not enabled
within domain`. So `AUTH0_DOMAIN` is never the custom domain. Without a custom
domain, leave `AUTH0_CUSTOM_DOMAIN` unset and sign-in uses `AUTH0_DOMAIN`.

Switching an install from one sign-in domain to the other signs everyone out once:
a session remembers the domain it was issued on.

## One-time setup

The Auth0 MCP token cannot grant scopes (`create:client_grants` is not in it),
so these two authorisations have to be clicked. Once, in one visit.

**1. Authorise the Account Service**

[Applications → Khipu — Account Service → APIs](https://manage.auth0.com/dashboard/us/<your-tenant>/applications/<m2m-client-id>/apis)
→ enable **Auth0 Management API** → grant exactly:

```
read:users    update:users
```

Nothing else. If it is easy to tick `read:users_app_metadata` "just in case",
that is the instinct this table exists to resist.

Then copy its secret from
[Settings](https://manage.auth0.com/dashboard/us/<your-tenant>/applications/<m2m-client-id>/settings)
into `.env.local`:

```bash
AUTH0_M2M_CLIENT_ID=<m2m-client-id>
AUTH0_M2M_CLIENT_SECRET=…
```

**2. Authorise the Branding Setup client, apply the theme, delete it**

[Applications → Khipu — Branding Setup → APIs](https://manage.auth0.com/dashboard/us/<your-tenant>/applications/<setup-client-id>/apis)
→ enable **Auth0 Management API** → grant:

```
read:branding    update:branding
```

There is no separate `branding_themes` scope — the theme endpoints are covered
by `update:branding`. (`delete:branding` comes along with the pair in the
dashboard's grid; it is unused.)

Add its credentials to `.env.local` **temporarily**:

```bash
AUTH0_SETUP_CLIENT_ID=<setup-client-id>
AUTH0_SETUP_CLIENT_SECRET=…
```

```bash
npm run auth0:branding -- --dry   # see exactly what will be sent
npm run auth0:branding
```

Then **delete the Branding Setup application** and remove those two lines.

## Two-factor

Enabled by `scripts/auth0-mfa.ts`, for the same reason branding is a script:
tenant config that only exists as dashboard clicks is undocumented and
unreproducible.

**Factors: a passkey, an authenticator app, and recovery codes. Not SMS.** A
texted code is defeated by a SIM swap, which is a phone-shop social-engineering
problem rather than a computing one, and NIST deprecated SMS as an out-of-band
authenticator in 2016. Offering it beside a passkey invites people to pick the
weak one.

Scopes on the **setup** client (add alongside the branding pair):

```
read:guardian_factors    update:guardian_factors
read:mfa_policies        update:mfa_policies
```

```bash
npm run auth0:mfa -- --dry      # show what changes
npm run auth0:mfa               # enable the factors — reversible, affects nobody
npm run auth0:mfa -- --enforce  # require it at every login
```

`--enforce` is a separate flag deliberately. Enabling factors changes nothing
for anyone; requiring them changes the next login for every existing user.

**Recovery codes are the whole safety net.** Required MFA, a lost phone and no
recovery code is an account nobody can reach — not the user, and not an
operator, because the point of this design is that we cannot impersonate them.
The code is shown once, at enrolment.

Managing it in-app (`Settings → Account`) needs three more scopes on the
**account service** client:

```
read:authentication_methods    delete:authentication_methods
create:guardian_enrollment_tickets
```

Enrolment redirects to Auth0's own screens rather than reimplementing QR codes
and WebAuthn ceremonies against a moving spec. Removing a factor refuses when
it is the last non-recovery one, since with MFA required that is a single
click to a permanently unreachable account.

## The login page

`scripts/auth0-branding.ts` derives the Universal Login theme from
`src/app/globals.css` — it parses the `:root` block rather than restating the
hex values, so the login page cannot drift from the product. Re-run it after
changing the tokens.

Universal Login has a single theme, not a light/dark pair, so it uses the light
palette. A login page that ignores the OS preference is a smaller surprise than
one whose colours have quietly diverged.

## Joining a second sign-in to a Khipu

A second way in (Google beside a password) joins the same Khipu when both prove the
same email. Khipu does not trust the address it stored at the last sign-in: before a
join it asks Auth0, through the machine client, whether the subject that vouched
still has that address, verified. An address the owner has since replaced, or a
subject Auth0 no longer holds, vouches for nothing, and the newcomer gets a Khipu of
their own. Without the machine client (`AUTH0_M2M_CLIENT_ID`) there is nothing to
ask, so the stored address decides. If Auth0 cannot be reached the sign-in fails and
nothing is created; trying again is safe.

## Editing sign-in details

`/account`, behind the avatar menu: **Profile** (name and email) and **Sign-in &
security** (how you sign in, and the second step). Nothing on that screen names
Auth0; a refusal is a plain sentence there and Auth0's own detail goes to the server
log (`docs/self-hosting/auth0.md` § The tenant is configured by a script). Three operations, deliberately separate:

- **Name** — a label. Written to Auth0, mirrored locally, instant.
- **Email** — a credential. `verify_email: true`, so it does not take effect
  until the link is clicked. Without that, anyone holding a live session could
  claim an address they do not control — and the address is how recovery works.
- **Password** — never passes through this app. `/dbconnections/change_password`
  sends a link. A form here would put the new password on our server and would
  let a hijacked session lock the real owner out; the link proves possession of
  the mailbox. It also needs no M2M token, so it still works on an instance
  with none.

Auth0 is the source of truth; every write goes there first and mirrors into
`users` only on success. The reverse order leaves the app confidently showing
an address you cannot sign in with, and no error anywhere.

### A recent sign-in, for the changes that decide who gets in (khipu-private#327)

Changing the email, linking Google, adding a passkey, removing a sign-in method,
setting up or removing a second step, and creating an access token each ask for a
sign-in in the last **15 minutes**. A name change, a password reset (the emailed link
proves the mailbox) and revoking a token do not. OWASP ASVS 5.0.0 7.5.1.

- **The proof** is the ID token's `auth_time` when it has one, and otherwise the
  moment the session was created (`lib/auth/recent-sign-in.ts`). The fallback is
  sound only because nothing can create a session without asking: a code or a
  passkey on Khipu's page always asks, and **every redirect to Auth0 sends
  `max_age`** (30 days), so a session minted silently from Auth0's single sign-on
  carries the original authentication time and reads as old.
- **Signing in again** is `/auth/login?prompt=login&max_age=0&returnTo=/account?reauth=done`,
  Auth0's own login screen, back to `/account`. Nothing to configure: the callback
  URL is the one sign-in already uses.
- **Adding a passkey is refused in `proxy.ts`**, at both SDK enrolment routes,
  because it never reaches a Service. The SDK routes that could do the same by
  another way are **closed**: `/auth/access-token` is turned off
  (`enableAccessTokenEndpoint: false`) and the `/me/*` and `/my-org/*` account-API
  proxies answer 404. Khipu uses none of them.
- **Google is the weak case, and it is Auth0's:** for a social login Auth0 can only
  vouch that an exchange with Google happened, so a browser still signed in to that
  Google account can pass the check without typing anything.

**Check after deploy:** wait out the 15 minutes (or sign in fresh with a method that
does not set `auth_time`) and try "Change" on the email. The page offers "Sign in
again"; Auth0's login screen must offer that person's own way of signing in — a
passkey, a code by email, Google — or they cannot get past it. A code-only person on a
tenant whose login screen offers only passwords would be stuck.

`AUTH0_DB_CONNECTION` defaults to `Username-Password-Authentication`. Set it if
the tenant's database connection is named anything else, or the email change
and the reset both fail with an unhelpful 400.

## The public API: Auth0 access tokens

`/api` accepts a personal access token (`khipu_pat_…`, minted in `/account`) and,
when this section is set up, an Auth0 access token. ADR-0010 has the reasoning.
This is not a fourth application above: it is an **API** in Auth0's sense, the
thing a token is issued *for*.

**1. Register the API.** [APIs → Create API](https://manage.auth0.com/#/apis):
Name `Khipu API`, Identifier `https://api.khipu.example.com` (or your own;
it is an identifier, not a URL anyone fetches), signing algorithm **RS256**.
Under *Permissions* add the scopes of ADR-0010 § Permissions, spelled exactly:
`khipu.read`, and `khipu.<resource>.read` / `khipu.<resource>.write` for each
resource. Khipu ignores any scope in a token that is not one of these.

**2. Tell Khipu the audience.** `AUTH0_API_AUDIENCE=<the identifier>`, beside the
three `AUTH0_*` variables that turn Auth0 on. Without all four, a JWT is a plain
`401`. The issuer is derived (`https://${AUTH0_DOMAIN}/`, and also
`https://${AUTH0_CUSTOM_DOMAIN}/` when that is set, since a token minted through the
custom domain names it) and the signing keys are fetched from the tenant's own
`/.well-known/jwks.json`, cached, and re-fetched when a token names a
key Khipu has not seen, so a key rotation needs no change here.

**3. A client for each flow.** *Applications → Create Application*: **Native** for
a CLI, a headless agent or a desktop client. Never *Machine to Machine*:
**client-credentials tokens are refused** (they have no user; ADR-0010), by the
`gty` claim and by the `…@clients` subject. Under *Advanced → Grant Types* tick
**Device Code** for the first flow, **Authorization Code** for the second.
In the API's settings turn on **Allow Offline Access** only if a client needs a
refresh token.

**4. The person must already exist.** The token's `sub` has to be a user Khipu
has seen: sign in to the web app once. An API call never creates a user, so a
token for a `sub` Khipu does not know is a `401`.

**What the token can do is exactly its `scope` claim**, intersected with the
Permissions above and nothing else: not Auth0 roles, not RBAC `permissions`.
Ask for the least you need. Writes are audited as `AUTH0_TOKEN`, naming the
client application (`azp`) and not the subject.

### Device authorization flow (a CLI or an agent with no browser)

```bash
# 1. Ask for a code. Auth0 ignores RFC 8707 `resource`; its parameter is `audience`.
curl -s https://$AUTH0_DOMAIN/oauth/device/code \
  -d client_id=$CLIENT_ID \
  -d audience=https://api.khipu.example.com \
  -d "scope=khipu.accounts.read khipu.transactions.read"
# -> device_code, user_code, verification_uri_complete, interval

# 2. The person opens verification_uri_complete and approves.

# 3. Poll every `interval` seconds until it stops answering authorization_pending.
curl -s https://$AUTH0_DOMAIN/oauth/token \
  -d grant_type=urn:ietf:params:oauth:grant-type:device_code \
  -d device_code=$DEVICE_CODE -d client_id=$CLIENT_ID
# -> access_token

curl -H "Authorization: Bearer $ACCESS_TOKEN" https://<khipu>/api/accounts
```

### Authorization code with PKCE (a desktop client)

Open `https://$AUTH0_DOMAIN/authorize` with `response_type=code`, `client_id`,
`redirect_uri` (a loopback or custom-scheme URI listed under *Allowed Callback
URLs*), `audience`, `scope`, `code_challenge=<S256 of the verifier>` and
`code_challenge_method=S256`. Exchange the returned `code` at `/oauth/token` with
`grant_type=authorization_code`, the same `redirect_uri`, `client_id` and the
`code_verifier`. A public client has no secret, and none belongs in one.

Access tokens are short-lived by Auth0's setting for the API (*Token Expiration*);
Khipu additionally refuses any token without an `exp`.

## Not done

**Social login (Google, Apple) — deliberately skipped.** Google would work
immediately on Auth0's development keys, but those are rate-limited and
explicitly not for production, so shipping it means owning a Google Cloud OAuth
client too. Apple has no development keys at all: it needs an Apple Developer
Program membership, a Services ID, a Team ID, a Key ID and a `.p8` private key.
Neither is hard; both are accounts to own and rotate. Revisit when there are
users who want them rather than because the button looks good.

---

## The tenant is configured by a script

Sign-in settings live in code (`src/lib/auth/tenant/desired.ts`), not in the
dashboard, so a change is reviewed and the tenant can be rebuilt. `npm run
auth0:tenant` reads the tenant, prints what would change, and applies it only when
told to (ADR-0014).

```bash
npm run auth0:tenant                 # dry run, the default: prints the diff, writes nothing
npm run auth0:tenant -- --apply      # sends the plan; run it twice and the second is empty
```

**What it owns, and only this:** the passwordless email connection and which web
apps use it, the apps' grants, bot detection on password and passwordless flows,
breached-password detection, the MFA policy together with a post-login Action that
asks a second factor only for password sign-ins, the Universal Login theme (from
`globals.css`), the login and signup text, and the tenant's display name. It
refuses to change anything else, and refuses a declaration that tries.

**Variables.** `AUTH0_DOMAIN` (the tenant's own domain, as for the app), and the web apps by id: `AUTH0_WEB_CLIENT_IDS`
(comma-separated; falls back to `AUTH0_CLIENT_ID`). `AUTH0_M2M_CLIENT_ID` names the
account-service app so it keeps `client_credentials`.

**Passkeys.** The script also turns passkeys on for the database login
(`options.authentication_methods.passkey.enabled`, passwords stay on), adds the
passkey grant (`urn:okta:params:oauth:grant-type:webauthn`) and Khipu's own address
to each web app's Allowed Web Origins and Allowed Origins (CORS), and sets the
passkey relying party to `AUTH0_RELYING_PARTY_ID`. Auth0 keeps the relying party on the custom
domain (`relying_party_identifier`, set with `PATCH /api/v2/custom-domains/{id}`),
not in tenant settings. The custom domain must already exist and be `ready`: the
script only checks it and never creates or changes it, and stops with a plain message
if it is missing. Required, with no default, because each names a domain only you
control: `APP_BASE_URL` (for example `https://khipu.example.com`),
`AUTH0_CUSTOM_DOMAIN` (`login.khipu.example.com`), `AUTH0_RELYING_PARTY_ID` (the parent
of both, `khipu.example.com`), and `AUTH0_EMAIL_FROM` once `RESEND_API_KEY` is set.
The relying party is not derived from the app's host, because an app on
`app.example.com` does not cover a custom domain on `login.example.com`. Optional:
`AUTH0_DB_CONNECTION` (default `Username-Password-Authentication`). Changing the relying party later makes every
saved passkey stop working, so the dry run says so beside that line. Adding a
passkey from a signed-in session ("Add a passkey on this device") uses Auth0's My
Account API, which this script does not configure: the My Account API must be activated
for the tenant, and each web app granted `create:me:authentication_methods` on it. Until
then that one button says it did not work, and signing in with a passkey is unaffected.

**Sign-in & security on `/account` (khipu-private#310).** "How you sign in" shows each passkey by
the app that holds it (khipu-private#328), device name, last use and whether it syncs, and "Remove"
deletes one at Auth0, so the
app's machine client needs `read:authentication_methods` and
`delete:authentication_methods` on top of `read:users` and `update:users`. Without them
the section says it could not read the passkeys and changes nothing: it fails closed.

**The app names come from a committed list**, `src/lib/auth/passkey-providers.json`, a
copy of the community AAGUID list
(github.com/passkeydeveloper/passkey-authenticator-aaguids). Nothing is fetched at
runtime, so the image needs no outbound access for it, and a retired upstream list
leaves this copy working. `npm run passkeys:update` refreshes it; a new passkey app shows
as plain "Passkey" with its device name until then. The list has no licence file and its
icons are the vendors' logos; it is bundled for the one purpose its README states, naming
passkeys in account settings, and must not be used for anything else.

**The screen never names Auth0, so read the log.** A refusal from Auth0 reaches the
reader as a plain sentence ("Khipu does not have permission to change your sign-in
settings right now"), and Auth0's own detail is written to the server log as
`[account] the identity provider refused <what> (<status>): <detail>`. A missing grant,
a wrong `AUTH0_DOMAIN` or an expired machine-client secret shows up there, not on
`/account`. "Add Google" needs the tenant's
`google-oauth2` connection enabled for Khipu's application. The return trip is a Khipu
page (`/account/link-google`) reached after Auth0's own callback, so no new callback
URL is needed. Setting a password by email only works for a person who already has a
password login; a code-only person has none to reset.

**Credentials, in order.** `AUTH0_MGMT_TOKEN` (a short-lived Management API token
from your own session, such as the Dashboard's API Explorer), else the existing
machine client (`AUTH0_M2M_CLIENT_ID` and `AUTH0_M2M_CLIENT_SECRET`). The script
never creates an application. The machine client holds only the read scopes
`docs/self-hosting/auth0.md` grants it, so a dry run may work with it and an apply will be refused;
use a token for applying, and do not widen that client to make the script pass.

**A plan-gated feature is reported, not retried.** Breached-password detection may
answer `402`; the script prints "needs a paid plan on this tenant" and carries on.
If the second-factor Action cannot be created, the MFA policy is left asking
everyone rather than relaxed to nothing.

**A partial run is safe to repeat.** The plan stops at the first failure, so what
was applied is a prefix of it, and running again finishes the rest.

### Email: Auth0's own sender stays until you are ready to switch

A new tenant has no email provider, and the script leaves it that way:
with no `RESEND_API_KEY` it never creates, changes or removes a provider, and the
dry run says so in one line. Auth0's built-in sender is for testing (a small daily
limit, and it cannot use your own templates: "Email template customization is not
available when using the built-in email provider",
https://auth0.com/docs/customize/email/email-templates), so the verification and
password-reset templates are not touched either until a provider exists. The
passwordless sign-in code email is a setting on the connection, and the script
already keeps its wording plain. Do this before anyone besides you is invited.

**When you are ready to switch** (Resend, sending from `no-reply@khipu.example.com`):

1. Create a Resend account and add the domain `khipu.example.com`.
2. In your DNS provider, add the records Resend shows for that domain: DKIM (a TXT or
   CNAME), SPF (a TXT, plus the MX Resend lists for the bounce subdomain) and,
   optionally, DMARC (`_dmarc`, `v=DMARC1; p=none`). Wait until Resend says
   "Verified". Set those records to DNS only, not proxied.
3. Create a Resend API key limited to sending. Put it in your environment as
   `RESEND_API_KEY`; never commit it, and it is never printed (the plan shows it
   as asterisks).
4. `npm run auth0:tenant` (dry run). Expect `email provider create smtp
   (smtp.resend.com)` and the two templates, `verify_email` and `reset_email`.
5. `npm run auth0:tenant -- --apply`.
6. In the Auth0 dashboard, Branding, Email Provider, press "Send test email" to
   yourself, then try a sign-in code and a password reset.

Resend is configured through Auth0's documented SMTP form (`smtp.resend.com`, port
465, user `resend`, the key as the password); Auth0 does not document a Resend
credentials shape. Auth0 never returns the key, so the script cannot see a rotated
key: to rotate, change it in Resend and in the dashboard's Email Provider page.

