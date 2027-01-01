# 45. A native app signs in through Khipu and holds an App Session

Date: 2026-12-28

Status: Accepted. The handoff, tokens and `authenticate` are built (#189), and so are
Signed-in devices and signing out on the phone (#190), the list of Session-only
Operations with `connectSource` (#191), and Bank Consent (#192). The redirect became a
private-use scheme, and authorizing asks first, on 2026-12-29 (#207). Refines ADR-0010
(credentials and Session-only Operations) and ADR-0018 (what `/api` accepts under OIDC).
Extends ADR-0040's cutoff to App Sessions.

## Context

A native iPhone app is being built on the public API, and it has no way to sign a
reader in:

- **Under OIDC the API accepts Personal Access Tokens only** (ADR-0018). The reader
  would mint one in a browser, move a 53-character secret to the phone, and do it
  again when it expires.
- **A PAT is refused what the app needs.** ADR-0010 makes storing a Connection's
  credentials Session-only, for a reason about agents: a bank password handed to one
  passes through a model's context. An app in the reader's hand has no model in it.
- **A cookie is no answer.** `/api` never reads one (ADR-0010), and a web session ends
  after three days at most.

A self-hoster should have to configure nothing: no client at their provider, no
environment variable, no DNS entry.

## Decision

**A native app signs in through Khipu's own sign-in and holds an App Session**, a new
kind of credential: a short-lived access token and a rotating refresh token, issued and
stored by Khipu. The configured Sign-in provider stays the root of trust. It sees one
client, Khipu, and never learns that the app exists.

### The handoff

It is OAuth 2.0 on the wire: authorization code (RFC 6749) with PKCE, S256 only
(RFC 7636), as RFC 8252 asks of native apps. A standard library can speak it, and a
later Android app needs nothing new.

- **`GET /oauth/authorize`** opens in the phone's browser with the PKCE challenge, the
  app's `state` and the device's name. It reads the web session, so it cannot be under
  `/api`, which reads no cookies.
- **`POST /oauth/token`** exchanges a code or a refresh token. It reads no cookie and no
  bearer; what it is sent is the whole proof. It answers in RFC 6749's JSON, not
  Problem JSON, which is why it too is outside `/api` and the spec. `proxy.ts` lets this
  one exact path past the sign-in redirect.
- **One client, `khipu-app`, with no secret and no registration.** A secret shipped in an
  app is public. There is no `scope` to ask for either: an App Session holds every
  Permission, as a cookie session does.
- **One redirect, `money.khipu.app:/callback`**, a private-use scheme in the reverse-domain
  form of RFC 8252 § 7.1. It is a constant, so any other value is refused on an error page
  and never redirected to. It is the same for every install and names no server, so a Khipu
  on a home network or a tailnet works as one on the internet does. The sign-in sheet
  catches it and hands it only to the app that opened the sheet.
- **Authorizing asks the reader once, naming the device**, in every sign-in mode. Another
  app could claim the scheme, so RFC 8252 § 8.6 says not to skip this. `GET` shows the page
  and changes nothing; its one button posts back, and only that issues a code. The post
  must carry this server's own `Origin`, and the page refuses to be framed.
- **A code lasts 60 seconds and works once.** Presented a second time with the right
  verifier, it is refused and ends the App Session it made. An app that lost the answer
  starts the handoff again.

**Authorizing asks for a recent sign-in**, the 15 minutes `createToken` asks for and for
the same reason: what is issued outlives the web session that made it. A stale or missing
one is sent through `/auth/login` with `prompt=login` and `max_age=0`, once. If the
reader comes back and there is still no proof, the app gets `access_denied` rather than
another round: a provider that sends no `auth_time` would loop for ever. The code already
treats that as no proof. (ADR-0018 describes a fallback to the session's creation time;
it was removed because a provider that ignores `prompt=login` passed through it.) A
sign-in that leads to no Khipu user, because its email is unconfirmed, gets no code.

### Limits

| | Lasts |
|---|---|
| Access token | 15 minutes |
| Refresh token | 30 days from its issue, so 30 days without opening the app ends the App Session |
| App Session | 90 days from sign-in, however much it is used; no token outlives it |

Tokens are 32 random bytes behind `khipu_app_` (access) and `khipu_apr_` (refresh), which
secret scanners can recognise, and only their SHA-256 is stored, as for a PAT. Every
request reads the App Session's row, so ending one takes effect on its next request and
not when its access token runs out.

**An ended App Session looks like any dead credential.** `/api` answers the same 401
`unauthenticated` Problem it gives every bad bearer, and the token endpoint answers
`invalid_grant`, neither saying why. The app needs one rule: on a 401, refresh; on
`invalid_grant`, sign in.

### Rotation, and a refresh that is retried

Each refresh returns a new pair. **A refresh token is spent when the pair that replaced it
is first used**, not when that pair is issued:

- **Refreshing again before then is a retry.** It returns another new pair and replaces
  the unused one. A phone loses answers all the time, and the app may not run again for
  hours, so the retry cannot depend on a clock.
- **Using the new pair**, its access token on `/api` or its refresh token here, spends the
  old refresh token. That write must commit before the request is served. It is not the
  best-effort, once-a-minute stamp of a last use.
- **A spent refresh token, or one from a replaced pair, ends the whole App Session** when
  it is presented, with an audit row. Two holders of one token cannot both go on: whichever
  comes second presents a token that is spent or replaced. Khipu cannot tell the thief
  from the owner, so both lose it and the owner signs in again.

The hashes of all of an App Session's refresh tokens are kept as long as it is, or an old
one would read as unknown instead of reused. An access token from the pair before stays
good for the rest of its 15 minutes, because requests may be in flight; one from a
replaced pair is refused. The app must run one refresh at a time, since two at once look
like a retry and one answer is then dead.

Ending on reuse has to COMMIT although the answer is a refusal. `defineOperation` rolls
back on a throw, so the Operation returns the outcome and the route turns it into
`invalid_grant`.

### The cutoff

**An App Session is as old as the web session that authorized it.** It copies that
session's creation time, by Khipu's clock, onto the code and then onto itself, and never
changes it. That time is what ADR-0040's `isEnded` compares and what the 90 days count
from.

- A refresh cannot make an App Session newer than the cutoff, as comparing a token's own
  issue time would allow.
- A code authorized before "sign out everywhere" and exchanged after it yields nothing.
- The provider's `auth_time` proves recency and is not used here: a provider's clock
  running slow would end an App Session the moment it was made.

The check runs at every door: the code exchange, the refresh, and `authenticate`, on the
read that finds the row. The account-security changes therefore end App Sessions by
raising the cutoff, as they already do, and write nothing to them. Signed-in devices
applies the same rule, so one the cutoff ended is not listed as signed in.

**An App Session is a row, so one device can be signed out**, which ADR-0040's cutoff
cannot do. That does not reopen its rejection of a session store: web sessions stay
stateless cookies.

### Single-user mode

There is no sign-in, so there is none to repeat: authorizing goes straight to the
confirmation. Its `Origin` check matters most here, where no cookie stands between another
site's form and a code. This is the trust ADR-0010 already gives that mode, where
anyone who can reach the port can mint a PAT. The App Session's age counts from the
moment of authorizing. The host check of `lib/auth/hosts.ts` covers both routes, or a
page that rebinds its own name could mint one.

**An App Session counts only under the sign-in mode it was made in.** The row records
Auth0, OIDC or none, and `authenticate` and the refresh compare it with the mode
configured now. Otherwise, turning sign-in on would leave whoever had reached the open
port signed in for 90 days, past the login that was added to keep them out. That mode has
no "sign out everywhere" button, so signing out each device is how access ends there.

### What it may do

**The Actor is `APP_SESSION{id}`.** It holds every Permission. Its writes are audited under
that id, so "which device did this" has an answer. The authorization itself is audited as
`SESSION`, because the reader made it in the browser. A refresh that only continues the
App Session changes nothing and writes no row (ADR-0010 § Audit).

**It counts as a session for named Operations and no others.** `isFirstParty` does not
include it. The service wrapper holds an explicit list of Session-only Operations that
also admit it, and `operation-parity.test.ts` gives each its reason:

| Operation | Why |
|---|---|
| `connectSource`, `saveConnection` | Storing a Connection's credentials. The reader types them into the app, and no model sees them. `saveConnection` is listed because `connectSource` calls it; only `connectSource` needs a route. |
| `startBankConsent`, `completeBankConsent` | Adding a bank and renewing its Consent. Both became Session-only when #192 added them to the spec, or any PAT with `khipu.sources.write` could start one. |

A PAT or an Auth0 token calling any of these still gets a 403. Hand-written guards, such
as the one that refuses before `connectSource` contacts the bank, must ask the same list.

**One Operation is an App Session's alone: ending itself**, which is signing out on the
phone. It names no id, so it can reach no other device.

**Everything else Session-only stays web-only:** creating, listing and revoking PATs;
listing App Sessions and ending others; storing, making, replacing or removing the bank
application's key; account security, "sign out everywhere" included; and a Subscription's
cancellation link. The rest of the bank application, its id and its Test, was never
Session-only: it takes `khipu.sources.write`, which an App Session holds. A stolen
phone must not be able to mint a longer-lived credential, lock its owner out, or
replace the key every bank read is signed with. Adding to the list is a reviewed change.

### Bank Consent

An app starts a Consent and completes it on the API. In between, the bank sends the phone's
browser to `/banks/callback`, the one address the reader whitelisted, whoever started it.

- **The state records that an app started it**, read from the Actor and never from the
  request. For those the callback forwards `state` and `code`, or `error`, to
  `money.khipu.app:/callback`. `error_description` is dropped and an `error` that is
  not a code becomes `server_error`, so no text a link carries reaches the app.
- **`proxy.ts` forwards before it looks for a session.** That browser may hold none, or
  another reader's. The lookup is by the state's hash and answers one yes or no. A state no
  app started and one nobody issued go on as they always did, to sign-in or to Connections.
- **Forwarding spends nothing and asks the bank nothing.** Completing does both, inside the
  caller's Scope, so a link sent to somebody else finds nothing in their Khipu. The code is
  no use to whoever sees it: only the reader's own application key can redeem it.
- **A dead state is one Problem, `bank-consent-state-invalid`**, for used, expired and another
  reader's alike. An expired one is still forwarded, so the app can say so.

## Considered options

- **A second client at the provider**, so the app signs in there directly. Rejected. Every
  self-hoster would register a native client and its redirect, and Khipu would have to
  accept provider tokens as bearers. Single-user mode has no provider to register with.
- **A pasted PAT.** It works today and stays the answer for scripts and agents. Rejected
  for an app: a long secret moved by hand, again at each expiry, and still refused the
  Sources Operations. Allowing PATs those would hand bank passwords to agents.
- **Provider tokens as bearers.** Rejected, as in ADR-0018. Khipu would keep or verify
  tokens whose format, lifetime and revocation differ by provider, and could not end
  one device.
- **A universal link, `https://khipu.money/app/callback`.** The first form of this decision,
  replaced by #207 before any app shipped. iOS opens the app on one only after Apple's own
  servers have read an association file from the domain, and the domain is fixed when the
  app is built. A Khipu served as `khipu.money` on a home network can never show Apple that
  file, and nothing its owner configures helps. It also made every install rely on that one
  domain. What it bought was no confirmation page, and a scheme no other app could claim.
- **Rotation that spends a refresh token as soon as it is exchanged.** The textbook form.
  Rejected because one lost answer signs the reader out and reads as theft in the log.
- **A grace period of some seconds for reuse.** The usual remedy. Rejected because it is
  wrong both ways: too short for an app suspended mid-refresh, and inside it a thief's
  copy works unnoticed.
- **Letting an App Session do all a cookie session can.** Simpler, with no list. Rejected
  because a phone is lost more often than a laptop, and `createToken` alone would turn 90
  days into a year.

## Consequences

- One new credential, in both schemas and both migration chains, and a third branch in
  `authenticate`. Under OIDC, `/api` now accepts PATs and App Sessions, and still no
  provider token.
- **Theft is detected late, not prevented.** A thief who takes the refresh token of a phone
  that never comes back online holds it until the limits, or until the owner signs that
  device out. The first use of a stolen access token is indistinguishable from the app's.
- **The app is not authenticated, only the reader.** A public client cannot be. A reader who
  completes the handoff by hand gets an App Session in a script, which is still the reader
  (ADR-0011).
- **Another app can claim the scheme.** One that did could receive a code, which is useless
  without the verifier that never leaves the app that asked. It could also start a handoff
  of its own, and the confirmation is what stands in the way: the reader is asked about a
  sign-in they did not start.
- On a phone without the app the redirect opens nothing, and the code dies in a minute.
- **A provider that omits `auth_time` cannot sign an app in**, as it cannot mint a PAT
  today. OpenID Connect requires the claim when `max_age` is sent.
- The handoff leaves a web session in the browser that ran it. Signing out on the phone
  does not end that one, so the app should use a private browser session.
- Changing the sign-in mode signs every device out.
- MCP authorization stays as ADR-0012 left it. The wire format leaves the door open.
