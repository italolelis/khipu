# The account page — a proposal

What this is: a design for `/account`, drawn from `docs/research/account-page-research.md`
(the evidence) and the repo's own rules (the constraints). Nothing here is built.
It is written to be approved, amended or refused, in that order, before code.

Proposed 2026-10-12 and approved the same day, with one amendment: no text a
reader can see names Auth0, anywhere in the product. Phase 1 is built; the
decisions are recorded at the end.

---

## What is wrong with the page today

1. **One idea in two cards.** "Sign-in details" holds name, email, password and
   two-factor; "Sign-in methods" holds passkeys, Google, email codes and the
   password again. Google, Apple and GitHub each file all of this under one
   section (research § 2, § 3). A reader looking for "how do I get in" has two
   places to look and the password in both.
2. **No answer to "am I safe?"** The page lists parts and never says what they add
   up to. Google answers with one status and its reason (research § 3); NIST
   SP 800-63B-4 § 4.1.2 names the condition worth reporting — at least two
   separate ways in.
3. **Provider words reach the reader.** "Held by Auth0", "Auth0 Guardian",
   "machine-to-machine", `read:users`, `AUTH0_DOMAIN`. Those are for whoever runs
   the instance, and they sit in the reader's way. `SignInMethods` is already
   clean and tested for it; `AccountCard` is not.
4. **A passkey row says less than Auth0 knows.** Name and date added only, while
   the API returns last used, whether it syncs, and the provider's model id
   (`aaguid`) — checked against Auth0's schema on 2026-10-12.
5. **Nothing asks you to prove it is you before a sensitive change.** Changing the
   email, removing a sign-in method or a second step, and creating a token all run
   on any live session. OWASP ASVS 5.0.0 7.5.1 (L2) requires "full
   re-authentication before allowing modifications to sensitive account
   attributes" — checked against the `v5.0.0` tag.
6. **No room to grow.** Billing, sharing with a Household and data export are on
   the way, and the page has no shape for a fourth or fifth section: it cannot get
   readings, because the rail draws readings only under a row and Account
   deliberately has none.

## The shape at seven sections

Every product read files the account area as a list of destinations, in this
order or close to it (research § 2). Khipu's version, with the vocabulary its
glossary already settled:

| Section | Holds | When |
|---|---|---|
| **Profile** | display name, email | now |
| **Sign-in & security** | status line, how you sign in, second step | now (merged) |
| **Access tokens** | Personal Access Tokens | now, unchanged |
| **Household** | Grants you have given and received | with `docs/roadmap.md` § 2.10 |
| **Billing** | plan summary, hand-off to Stripe | hosted Khipu only |
| **Your data** | export first, then delete | with `docs/roadmap.md` § 3.4 |

Sessions and devices go inside Sign-in & security when they come (Linear does
this), not as a seventh row, unless Auth0 turns out to list sessions richly
enough to deserve one — not checked.

**Names, and the ones refused.** "Billing", not "Subscriptions" (Khipu's own
`/subscriptions` is the reader's recurring payments) and not "Plan" (a rail group
already carries it). "Household", because `GLOSSARY.md` settled it; Google files
the same idea as "People & sharing" and Apple as "Family Sharing". "Your data",
not "Data & privacy", because `/privacy` is the public policy. "Account" stays
the page name: the glossary records it as the second meaning of the word, and
every comparable uses it for exactly this.

## Phase 1 — one page, three sections, no rule changed

```
Account                                                 ← title, no card (TITLE_ROUTES)

┌ Profile ─────────────────────────────────────────────────────────┐
│ Display name   [ Ana                    ]  Save                  │
│ Email  ✓ confirmed   [ ana@example.test       ]  Change         │
│ Last signed in 12 Oct                                            │
└──────────────────────────────────────────────────────────────────┘
┌ Sign-in & security ──────────────────────────────────────────────┐
│ ✓ Three ways in, and your password asks for a second step.      │
│                                                                  │
│ How you sign in                               [ Add a passkey ]  │
│   Passkey · iCloud Keychain · syncs      last used 2 days ago  × │
│   Google · ana@gmail.example                      in use now     │
│   Email codes · ana@example.test                               × │
│   Password · ana@example.test                 Change by email    │
│                                                                  │
│ Second step — asked after your password                          │
│   Authenticator app                       last used 3 Oct      × │
│   Recovery code                                                  │
│   [ Add another ]                                                │
└──────────────────────────────────────────────────────────────────┘
┌ Access tokens ───────────────────────────────────────────────────┐
│ unchanged                                                        │
└──────────────────────────────────────────────────────────────────┘
```

**Profile** is name and email, because that is where a person looks for "change my
email" — beside their name, as at Google. The email row says it is also where
sign-in codes go. "Last signed in" moves here from the foot of the old card.

**Sign-in & security** replaces both old cards:

- **The status line** is computed in TypeScript from the methods and the second
  step, never phrased by a model, and it states its condition rather than a score
  (research § 3 found no primary source for a numeric score):

  | Condition | Line |
  |---|---|
  | could not read the list | Unknown, with the reason (the khipu-private#323 rule) |
  | one way in | "Only one way in. Add a second, so losing it never locks you out." |
  | several, all one kind | "Every way in is a passkey. Add a different kind too…" |
  | a password and no second step | "N ways in, but your password has no second step yet." |
  | otherwise | "N ways in, and your password asks for a second step" / "…none of them is a password" |

  N counts KINDS of sign-in, not rows: two passkeys synced through one phone's
  account are not two separate ways in (review, 2026-10-12). The action for each
  warning is the button directly below it, so the line carries none of its own.

- **How you sign in** is today's `SignInMethods` list, plus last used and
  "syncs" / "this device only" on each passkey (Auth0's `last_auth_at` and
  `credential_backed_up`). The password row carries the reset link, so the
  password appears once. FIDO's wording, not the industry's: "syncs across your
  devices", never "synced" or "device-bound" (research § 3).
- **Second step** is today's two-factor list, captioned with what it actually
  guards: the tenant's Action asks for it after a **password** sign-in only
  (`lib/auth/tenant/desired.ts`). The SMS paragraph is already gone (466c7af).
- **No provider anywhere in the copy** (the owner's amendment). A section that
  cannot be edited says so in plain words, in a `Callout` whose title is the claim;
  a refusal from the identity provider becomes a sentence about the reader's own
  change (`failureMessage` in `lib/auth/management-core.ts`), and the provider's
  detail goes to the server log for whoever runs the instance (`docs/self-hosting/deploy.md`).
  `account-page.test.tsx` searches every state for the words that would give it
  away, and the Service tests do the same for every refusal.

**Budget.** The method and device rows are the reader's data, so they carry
`data-record` and the word budget does not count them (`docs/concepts/design.md` § The word
budget). The prose above the fold — section titles, the status line, the
captions — has to come in under 160, and `npm run screens` is run on both themes
and both widths before it ships.

**Out of phase 1, each its own issue:**

- **Ask again before a sensitive change** (ASVS 7.5.1, 7.4.3; NIST § 4.1.2):
  email change, removing a sign-in method or second step, creating a token. The
  mechanism already exists for Google linking (`prompt=login`); it needs a
  freshness check on the session's sign-in time. A security change, reviewed as
  one, not a side effect of a redesign.
- **Name passkeys by provider** from `aaguid` ("iCloud Keychain", "Google
  Password Manager"). It needs a lookup table of provider ids, which is new data
  to maintain, and web.dev says to use it for display only because it can be
  forged without attestation (research § 4). The wireframe shows it; phase 1
  ships the device name instead.
- **Tell the old address when the email changes** (OWASP Authentication Cheat
  Sheet). Whether Auth0 already does is not checked.

## Phase 2 — readings, when a fourth section arrives

The trigger is a measurement, not a date: the fourth section (Household or
Billing, whichever lands first), or the page crossing the 3.5-screen ceiling.
Until then one page with headings is what GOV.UK says to try first (research § 1).

```
rail, ONLY while on /account          content
  …
  Account                             Profile & security   ← default reading
   ├ Profile & security
   ├ Access tokens
   ├ Household        (with § 2.10)
   ├ Billing          (hosted only)
   └ Your data        (with § 3.4)
```

**This changes a rule.** Today the rail draws readings only under a row, and
`ACCOUNT_SECTION` says the rail must not draw Account, so an `/account` entry in
`SUB_NAVS` would be drawn nowhere. The proposed amendment: **the rail draws the
current route's row and readings even when that route has no row of its own.**
The avatar stays the only door — you cannot reach Account from the rail when you
are anywhere else — so `docs/concepts/design.md` § 4's argument survives intact. The precedent
is already in the rail: a property's readings open only once you are on that
property (`docs/agents/navigation.md` § dynamic routes). It would be recorded as
an ADR amending ADR-0001's consequence and the `ACCOUNT_SECTION` comment, with
the sidebar change and its test in the same PR.

Refused alternatives: a permanent rail row (two doors, undoes § 4); tabs or a
switcher inside the page (`docs/agents/navigation.md` calls a third navigation
"the thing to refuse", and GOV.UK says tabs are not page navigation).

## Billing, sketched now so phase 1 does not paint it into a corner

Only on a hosted instance with billing configured — it renders nothing otherwise,
as `SignInMethods` renders nothing without Auth0.

- **One summary**: the plan, the price, and the next charge date — or a withheld
  reason ("Your trial ends on 1 November; nothing has been charged"), never a
  dash. If it is drawn as a `Stat`, the figure audit binds it.
- **Everything else is Stripe's.** Payment method, invoices, cancellation and
  switching plans go through a portal session created server-side and a redirect
  with a `return_url`; the portal cannot be framed (research § 5). Deep links
  (`payment_method_update`, `subscription_cancel`) let each button open exactly
  one action, with the consequence of cancelling stated on Khipu's side first.
- **Before launch, ask a lawyer** about § 312k BGB's cancellation button and
  Directive (EU) 2023/2673 Art. 11a (from 19 June 2026). The research flags both
  and settles neither.

## Open questions found on the way

- **Does a passkey sign-in get asked for a second step?** The Action skips the
  second step unless `event.connection.strategy === "auth0"`, and passkeys live on
  the database connection, whose strategy is `auth0`. **Not pursued** (the owner,
  2026-10-12): the status line and the "Second step" caption are worded to stay
  true either way, and anyone with a second step enrolled always sees it.
- **Does Auth0's Management API list sessions?** Decides whether "Sessions" is a
  list or a single "sign out everywhere" action.

## Decisions (the owner, 2026-10-12)

1. **Phase 1 as drawn, amended: no text reference to Auth0 in the product.** "No one
   needs to know what we use under the hood." Built: Profile, Sign-in & security
   with the status line, passkey last used and sync, and every reader-facing string
   that named the provider rewritten — the account screen, the Account menu's
   description, the error page, the Service's refusals and the identity provider's
   relayed errors. **The one exception is the privacy policy**, which keeps "What
   Auth0 holds": it is the page that tells a person who holds their data, and
   that is the one place the name is the point.
2. **Email in Profile.**
3. **The phase 2 rule change is agreed in principle.** It ships, with an ADR, in the
   PR that adds the fourth section.
4. **Re-authentication and provider names are their own issues:** khipu-private#327 (ask for a
   recent sign-in before sensitive changes) and khipu-private#328 (name each passkey by the app
   that holds it).
5. **No "Sign out" link on the page.** The old card ended with one; the avatar menu
   carries it directly under "Account", which is the page's one door.
6. **The public API still says "Auth0 access token"**, and `AUTH0_TOKEN` stays an
   enum value on the wire: an API client fetches that token from Auth0 itself, and
   renaming the value would break every client. Hiding Auth0 behind Khipu's own
   endpoints is a possible future change, not part of this one: khipu-private#329.
