# 40. Ending access is a per-user cutoff

Date: 2026-12-12

Status: Accepted. Settled by the owner after a security review. Refines ADR-0010
(tokens) and ADR-0018 (sessions). Implemented. Extended by ADR-0045 to App Sessions.

## Context

Every credential Khipu accepts carries its own proof and has no server record.
The Auth0 SDK keeps its session in a cookie (the stateless store, one day rolling
and three days absolute). The OIDC adapter does the same with a sealed cookie
(ADR-0018). An Auth0 access token on `/api` is a signed JWT. A Personal Access
Token is a row, but nothing revoked it except the owner pressing Revoke.

So none of the steps an owner takes to throw someone out did that:

- Removing a passkey, a second factor or a Google login, resetting the password
  or changing the email all left a copied session cookie working for up to three
  days. They also left an access token working until its `exp`.
- A token minted from a borrowed session outlived every one of those steps for
  up to a year.
- A detached Google login, signing in again, matched the owner's other Identity
  by verified email. The join re-attached it, while the screen said "removed".
- A logout could be undone by a request already in flight. Its response re-set
  the OIDC cookie after logout had cleared it.

The account research had already named the requirement (ASVS 7.4.3: end other
sessions after a factor change) and left "sign out everywhere" as an open
question. Nothing implemented it.

## Decision

**A user has one cutoff, `users.sessions_valid_after`, and a credential issued
before it does not count.** A credential states when it was issued: the Auth0
session's `internal.createdAt`, the OIDC cookie's `createdAt`, the access token's
`iat`. The comparison is strict, so a credential issued in the same second as the
cutoff stands. That is how the owner signs in again straight after. A credential
that states no issue time is ended once a cutoff exists, because it cannot show
it is newer.

**Every account-security change raises it to now and revokes every token, in
one transaction with its audit row.** The changes are: removing a sign-in method
or a passkey, removing a second factor, requesting a password reset, changing
the email, and the new session-only Operation "sign out everywhere" (a button
on the account page). They all go through `recordAccountChange`, which keeps the
list. Adding a way in (an enrolment, a passkey, a Google link) ends nothing.
Revoking the tokens writes its own audit row (`revokeAllTokens`), so the log
says the tokens went and not only that the sign-in changed.

**The cutoff is checked where the user is already read.** `identities.bySub`
returns it, so the API's door (`authenticate.ts`) and sign-in (`sign-in.ts`)
check it at no extra cost. The proxy is the one place that has not read the user
yet. It makes one indexed read per signed-in request (about 0.1 ms on SQLite in
the test store) and sends an ended session to sign out. Under Auth0 that is
`/auth/logout`, the only thing that clears the SDK's cookie. Under OIDC the
cookie is cleared and the request is treated as having no session. Sign-in's own
check is the backstop: it refuses whatever gets past, so an ended session is
never served as the user. The result is a sign-out or a 401, never a 500.

**A removed subject is remembered.** `removed_identities` holds
`(user_id, auth0_sub)`. The stored subject already names its issuer: an Auth0
subject is unique within the tenant, and an OIDC one is `oidc:<issuer>#<sub>`.
`detach` writes the row in the same transaction as the delete. The
verified-email join refuses a subject the candidate user removed, so the
subject is neither joined nor made into a new user. A new empty Khipu would hold
the subject, and then the owner could never link it back. Linking it again on
purpose (the Google link, which needs the owner's own recent session) attaches
it and deletes the row.

**Logout marks the browser.** OIDC logout sets `__Host-khipu-signed-out` to the
time of logout. A session cookie created at or before that time is refused, so a
roll that lands after logout brings nothing back. The next sign-in clears the
marker. This is per browser on purpose, because logout means this device. Ending
every device is the cutoff's job.

## Rejected

**A server-side session store.** The Auth0 SDK can keep sessions in a store, and
then any one session could be revoked. That needs a store reachable from the
proxy on every request (Redis or a table), a schema for the SDK's session shape,
and a sweep. It also needs the same again for the OIDC adapter, which has its own
cookie. It would buy per-device revocation, which nobody asked for, at the cost
of making every request depend on a stateful store the self-hosted install does
not otherwise need. The cutoff is one integer column, and the read it needs
already happens.

**Auth0's session and refresh-token revocation APIs.** They end what Auth0 holds,
not the cookie the SDK already issued. They do nothing for the OIDC adapter.

**Bumping the cutoff on every logout.** Logout on a phone would then sign the
laptop out. Logout means this device, and the marker does that.

## Consequences

- **A cutoff is not per-device revocation.** It ends every session, this one
  included: the owner who removes a passkey signs in again. "Sign out this other
  device" cannot be expressed. A copied cookie and the owner's own are
  indistinguishable to it, and that is the point of it.
- The account-security changes now sign the owner out. That is the cost of a
  rule that has no exceptions an intruder could use.
- One indexed read per signed-in request in the proxy. Measured at about 0.1 ms
  on the SQLite test store. On Postgres it is a round trip on the pool the page
  is about to use anyway.
- A removed login whose verified email matches one of the owner's remaining
  sign-ins cannot sign in by itself, even to start a Khipu of its own, until the
  owner links it back. One with another address was never joined to the owner and
  still signs in as a user of its own, as before; the record is per user.
- Under OIDC, a provider's own deprovisioning still does not end a session
  before its three days. The provider is never asked. The owner's sign out
  everywhere now does end it.

## What a cutoff does not do

- **It ends Khipu's own credentials, not the identity provider's session.** The cutoff
  is Khipu's: the Auth0 SDK cookie, the OIDC adapter's cookie and Khipu's access
  tokens. Auth0's own session at its login domain, and the OIDC provider's, are
  untouched. Someone who still holds a live provider session can therefore sign in
  to Khipu again silently, with no prompt, and is issued a credential newer than the
  cutoff. Ending access for good means ending the sessions at the provider as well:
  **the operator (or owner) should end the user's sessions at Auth0, or at the OIDC
  provider, after "sign out everywhere"** (Auth0 dashboard, user, sessions; the
  provider's own console otherwise). Under OIDC, sign-in methods are managed at
  the provider and not in Khipu, so removing one there is what ends it; Khipu's
  cutoff cannot do that for it.
- **A password reset raises the cutoff when it is REQUESTED from Khipu, not when it is
  completed, and a reset done on Auth0's own "forgot password" page raises nothing.**
  Khipu learns of neither completion. The session cookie's claims carry no
  `last_password_reset`; Auth0's user profile does, but reading it needs a Management
  API call at sign-in, and the sign-in the SDK performs (`/auth/callback`) offers no
  point that Khipu owns. The existing reads are the wrong place: `resolveSignIn` runs
  on every request, and the live read behind the email join runs only for a subject
  Khipu has never seen. Building a callback hook for one field is a new integration,
  so it is not built. Until it is, an owner who resets their password on Auth0's page
  and fears a copied session should press "sign out everywhere", which raises the
  cutoff itself.
