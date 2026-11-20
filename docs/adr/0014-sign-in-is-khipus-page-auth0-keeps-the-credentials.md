# 14. Sign-in is Khipu's page; Auth0 keeps the credentials

Date: 2026-10-11

Status: Accepted. Extends ADR-0010, which made Auth0 the root of trust; nothing here moves
that root. Settled in a grilling session; the evidence is
`docs/research/auth0-custom-login-research.md`. Refined by ADR-0018: these credential screens
are an Auth0-mode feature; under OIDC the provider owns them.

## Context

The maintainer wanted Khipu's own sign-in and registration pages instead of Auth0's hosted
screen, with **passkeys and email codes first**, Google and passwords still available, and
**anyone able to register**. The tenant is on Auth0's free plan: a custom page template
returns `402 Payment Required`, and Advanced Customizations for Universal Login (the only
way to make Auth0's own screens fully Khipu's) could not be confirmed available on it.

Three facts decided the shape:

- `@auth0/nextjs-auth0` v4 ships **headless passkey and passwordless clients**: a passkey or
  an emailed code can open a session from Khipu's own page, with no redirect and no password.
  It has **no password-form helper**; Auth0 recommends the password grant only where a
  redirect is impossible.
- **A passkey is bound to a domain forever.** Auth0 sets the relying party to the custom
  domain by default, which a page on the product's host cannot use; its docs say to set it
  to a parent covering both the sign-in host and the product, and not to the bare apex.
- Auth0 gives every Sign-in method its own Identity, and Khipu has minted a new user for any
  Identity it has not seen (`userIdForAuth0Sub`). One person signing in two ways became two
  users — the second empty, reading as data loss.

## Decision

1. **Khipu owns `/login` and `/signup`.** Passkeys and email codes run on those pages through
   the SDK's headless clients. **Passwords and Google hand off to Auth0's Universal Login**,
   branded as far as the free plan allows. Khipu never receives a password.
2. **Khipu is served from `khipu.example.com`**, Auth0 from the custom domain **`login.khipu.example.com`**,
   and the **passkey relying party is `khipu.example.com`** — the parent of both. The domain is
   chosen for Khipu so the relying party never has to move; it may stay private (public DNS
   for the Auth0 host only, a local rewrite for the app) and go public later without changing.
   *Amended 2026-11-20:* the three are configuration with no default
   (`APP_BASE_URL`, `AUTH0_CUSTOM_DOMAIN`, `AUTH0_RELYING_PARTY_ID`). The tenant script
   once fell back to the maintainer's own domains, which would have bound another
   operator's passkeys to someone else's relying party.
3. **Registration is open** to anyone who can reach Khipu. It starts with an email and a
   code; a passkey is offered once the email is proven. A password signup confirms its email
   before Khipu creates a user.
4. **Identities join automatically only when both prove the same email.** Different emails
   are joined by the person, signed in, from `/account`'s Sign-in methods. An unverified email
   never joins anything: that is the takeover route.
5. **A second factor is asked only for password sign-ins.** A passkey is already two factors;
   an email code proves the inbox.

## Considered options

- **A Khipu password form calling the password grant.** Rejected: Khipu would hold raw
  passwords, Auth0's attack protection and MFA weaken, and the SDK offers no supported way to
  hand the tokens to its session.
- **Auth0's hosted screen only, restyled.** Rejected as the main path: on the free plan it
  takes a logo and colours, not a page.
- **Staying on the maintainer's personal domain.** Rejected because every passkey made there
  would break on a later move.

## Consequences

- **Changing `khipu.example.com` invalidates every passkey.** That is the cost of decision 2 and the
  reason the domain was bought first.
- Auth0's built-in email sender is for testing only. Email codes are the main way in, so a
  real sender on `khipu.example.com` is a prerequisite for opening registration to anyone else.
- On a network with split DNS, `login.khipu.example.com` must resolve to Auth0, not to your own
  local rewrite, or sign-in fails at home while working everywhere else.
- Self-hosted mode (no Auth0 configured) is unchanged: one user, no sign-in pages.
