# The account page — primary-source research

What this is: the evidence base for redesigning `/account` as it grows from three
sections (sign-in details, sign-in methods, access tokens) to about seven, billing
first. It answers seven questions from the organisations that own the guidance,
compares the current page to them, and ends with ranked recommendations checked
against the repo's rules. It designs nothing and changes no code.

Researched 2026-10-12. Every claim carries its URL. **SUMMARY** marks a page that
reached me through a fetch tool's summariser (check wording before quoting in copy);
everything else was read on the page or in the owner's source repository. Code
claims come from reading the tree (the `AccountCard.tsx` edits uncommitted when I
started are now commit 466c7af); nothing was run or measured. Revisions cited: NIST
SP 800-63B-4 (the 2025 revision; the pages.nist.gov copy is stamped 26 Aug 2025),
OWASP ASVS 5.0.0 (tag `v5.0.0`), WCAG 2.2 (12 Dec 2024), WebAuthn Level 3 (W3C
Recommendation, 25 Aug 2026), Regulation (EU) 2016/679.

**Bottom line.**

1. None of the five products read uses one long page or tabs for the account area;
   each is a list of destinations. GOV.UK and NN/g say tabs are for a few related
   views, not navigation.
2. Sign-in methods and two-factor are one section at Google, Apple and GitHub. Khipu
   splits them across two cards.
3. Linear and Vercel call billing "Billing". Google and Apple use "subscriptions"
   for what you pay others, which is Khipu's Subscriptions feature, and Khipu's rail
   already has a group named Plan. Avoid both words.
4. Stripe's customer portal cannot be shown in an iframe: payment method, invoices
   and cancellation are a hand-off, with a short summary kept in the app.
5. ASVS 5.0.0 7.5.1 asks for full re-authentication before changing email, MFA or
   recovery information. Khipu's account actions do not.
6. One recommendation needs a rule changed: giving `/account` its own readings.

---

## 1. One page, a sidebar, or tabs

- GOV.UK tabs, https://design-system.service.gov.uk/components/tabs/: tabs suit
  content where "the first section is more relevant than the others" and users "will
  not need to view all the sections at once"; do not use them "as a form of page
  navigation". Test "without tabs first": fewer words, "multiple pages", "a single
  page, separated by headings", or "a table of contents". Navigation links suit
  services used repeatedly with several tasks and no fixed order; "manage their
  accounts" is a listed example (https://design-system.service.gov.uk/patterns/navigate-a-service/).
- NN/g tabs, https://www.nngroup.com/articles/tabs-used-right/ (2 Aug 2024, SUMMARY):
  fewer tabs; an overflowing bar becomes a carousel and "the hidden tabs become less
  discoverable". NN/g vertical navigation, https://www.nngroup.com/articles/vertical-nav/
  (16 May 2021, SUMMARY): "an excellent choice for sites where the navigation is
  likely to grow", at the cost of "a lower content-to-chrome ratio".
- Apple HIG sidebars, https://developer.apple.com/design/human-interface-guidelines/sidebars:
  "show no more than two levels of hierarchy". Tab bars: fewer is easier; for a
  complex structure "consider a sidebar". Settings: "Minimize the number of settings
  you offer" (https://developer.apple.com/design/human-interface-guidelines/settings).
- Products: GitHub's settings are a left sidebar, each item a page, with an "Access"
  group (docs source, https://github.com/github/docs `data/reusables/user-settings/`).
  Vercel: "Authentication" in "the list near the left side of the page"
  (https://vercel.com/docs/accounts). Google, Apple and Linear list sections as
  separate entries (section 2).

**When each wins (my reading, not a quoted rule).** One page with headings and a
contents list while sections are short and few; a sidebar of destinations once a
section is a list that grows (sessions, invoices) or the page passes a length
ceiling; tabs for two readings of one thing, not for account sections.

## 2. Grouping and naming

| Product | Profile | Sign-in and security | Sessions | Apps, tokens | Billing | Data, delete |
|---|---|---|---|---|---|---|
| Google (Android list) | Personal info | Security & sign-in | Your devices | Security Checkup: "Remove risky access" | Wallet & subscriptions | Data & privacy |
| Apple | Personal Information | Sign-In & Security | Devices | Sign in with Apple | Payment & Shipping; Media & Purchases | Data and Privacy page |
| GitHub | not read | Password and authentication | Sessions | Developer settings | Billing and licensing | Account |
| Linear | not read | Security & access | inside Security | Personal API keys, inside Security | Administration > Billing (admins) | not read |
| Vercel | Settings | Authentication | not read | not read | team Settings > Billing, "Plan" | KB guide |

Sources: Google https://support.google.com/accounts/answer/3118621 (the Android
"Manage your Google Settings" list, which may differ from the web sidebar) and
https://support.google.com/accounts/answer/46526; Apple
https://support.apple.com/guide/mac-help/mchl3f671010 and
https://support.apple.com/en-us/102283; GitHub reusables above (its two-factor setup
steps also start at "Password and authentication", in the docs source's
`configuring-two-factor-authentication.md`); Linear
https://linear.app/docs/security-and-access and https://linear.app/docs/billing-and-plans
(SUMMARY); Vercel https://vercel.com/docs/plans/pro-plan.

**Canonical:** Profile; one Sign-in and security section; a sessions or devices
list; apps or tokens (inside security at Linear and Google, "Developer settings" at
GitHub); Billing; data and delete last. Email is not canonical: Apple files contact
information under Sign-In & Security, Google under Personal info.

**Danger zone.** GitHub puts "Delete your account" at "the bottom of the Account
Settings page"; Google nests it under Data & privacy > "More options", after "Review
& download your Google Account info" (https://support.google.com/accounts/answer/32046).

**Collisions in Khipu.** `/subscriptions` is the user's own recurring payments; the
rail has a group named Plan (`src/lib/navigation.ts`); `GLOSSARY.md` uses "plan" for
instalment and equity plans, and § Member warns that "Account" already means a bank
account and the sign-in behind the avatar.

## 3. Security state at a glance

- Google shows one status, not a score: a green shield for "your account is
  healthy", or an exclamation point in blue (tips), yellow (important) or red
  (urgent), leading to Security Checkup (recovery options, a passkey, 2-Step
  Verification, risky app access; https://support.google.com/accounts/answer/46526).
  Its "Security & sign-in" page holds "How you sign in to Google": 2-Step
  Verification and "Passkeys and security keys"
  (https://support.google.com/accounts/answer/13548313).
- NIST SP 800-63B-4 § 4.1.2: "encourage subscribers to maintain at least two
  separate means of authentication", the sentence a status line would report on.
  § 8: write "in plain language" and "avoid technical jargon"
  (https://pages.nist.gov/800-63-4/sp800-63b.html). FIDO: say "passkeys on devices"
  and "passkeys on security keys", not "synced" or "device-bound", "technical terms
  not meant for end users"
  (https://www.passkeycentral.org/design-guidelines/optional-patterns/passkey-management-ui-best-practices-for-combining-all-passkey-types).
- NOT FOUND: any primary source defining a numeric security score.

## 4. Passkey management

- Google, https://web.dev/articles/passkey-management (15 May 2025): a list with a
  name that "ideally matches the passkey provider ... based on the AAGUID" (device
  name otherwise), provider logo, created and last-used times, a non-sync indicator,
  rename and delete. Allow several passkeys, not two from one provider. Before the
  last one goes, "make sure they understand". Keep "a central hub" to create them.
- AAGUID, https://web.dev/articles/webauthn-aaguid (2024-03-18): names the
  authenticator model, not the instance; all zeros means unknown; "should only be
  used to help users with passkey management", because without attestation it can be
  forged and Apple and Android passkeys had none as of March 2024.
- FIDO Passkey Central: a prompt when no passkey exists, "one card per passkey",
  passkeys above passwords
  (https://www.passkeycentral.org/design-guidelines/required-patterns/create-view-and-manage-passkeys-in-account-settings).
  Removal needs a confirmation, names the fallback for the last one, and says "This
  passkey can no longer be used with any device"; also tell people to remove it from
  their credential manager, since "there is no way for the service provider to
  remove the private key"
  (https://www.passkeycentral.org/design-guidelines/optional-patterns/remove-passkeys-from-service-provider-account-settings).
- WebAuthn L3 § 5.1.10.3 (https://www.w3.org/TR/webauthn-3/): while the user is
  authenticated a relying party "SHOULD prefer" `signalAllAcceptedCredentials()`, so
  the provider drops removed passkeys.
- Offer "create a passkey" at sign-in, in security settings, after recovery and after
  re-authorisation (https://developers.google.com/identity/passkeys/ux/user-journeys).
- Auth0 returns per passkey `name` (max 20 characters), `created_at`, `last_auth_at`,
  `credential_device_type`, `credential_backed_up`, `user_agent`, `aaguid`
  (https://auth0.com/docs/api/management/v2/users/get-authentication-methods.md,
  SUMMARY of the schema).

## 5. Billing and plan

- **Stripe's portal** (https://docs.stripe.com/customer-management): customers
  update billing details, tax IDs, payment methods and subscriptions, cancel at once
  or at period end, and pay, view and download invoices. It can offer a retention
  coupon and collect a reason (https://docs.stripe.com/customer-management/cancellation-page).
- **Limits:** "You can't display the customer portal inside an iframe"; a
  subscription with several products, usage billing or a trial can be cancelled but
  not updated; at most 10 products to switch between.
- **Linking:** create a portal session and redirect to its "short-lived URL" with a
  `return_url`, after authenticating the customer on your site
  (https://docs.stripe.com/customer-management/integrate-customer-portal); or a
  no-code emailed login link (https://docs.stripe.com/customer-management/activate-no-code-customer-portal).
  Deep links open one action with other navigation hidden: `payment_method_update`,
  `subscription_cancel`, `subscription_update`
  (https://docs.stripe.com/customer-management/portal-deep-links).
- **In-app patterns.** Linear's billing page: plan, payment, billing email, history,
  failed charges (https://linear.app/docs/billing-and-plans, SUMMARY). Vercel:
  Settings > Billing > "Plan" with "Downgrade Plan", the consequence written beside
  it ("all active members except for the original owner are removed",
  https://vercel.com/docs/plans/pro-plan). GitHub: deleting an account ends billing
  "immediately" (https://docs.github.com/en/account-and-profile/reference/personal-account-reference).
- **Cancellation law, flagged not advised.** § 312k BGB requires a "Verträge hier
  kündigen" button leading to a confirmation page with a "jetzt kündigen" button, but
  excludes "Webseiten, die Finanzdienstleistungen betreffen"
  (https://www.gesetze-im-internet.de/bgb/__312k.html). Directive (EU) 2023/2673
  Art. 11a adds a "withdraw from contract here" function from 19 June 2026
  (http://publications.europa.eu/resource/celex/32023L2673). Whether either covers
  Khipu I did not settle.

## 6. Sensitive and destructive actions

- ASVS 5.0.0 V7 (https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x16-V7-Session-Management.md):
  7.5.1 (L2) "full re-authentication before allowing modifications to sensitive
  account attributes ... such as email address, phone number, MFA configuration, or
  other information used in account recovery"; 7.5.2 (L2) view and end sessions;
  7.4.3 (L2) offer to end other sessions after a factor is changed or removed. V6
  (`0x15-V6-Authentication.md`): 6.2.3 (L1) a password change needs the current
  password; 6.3.7 (L3) notify users after updates to authentication details, "such
  as credential resets or modification of the username or email address".
- NIST SP 800-63B-4 § 4.1.2: adding an authenticator needs authentication at the
  lower of the account's highest AAL and the new authenticator's, and "SHALL notify
  the subscriber via a mechanism independent of the transaction"; § 4.6: at least two
  notification addresses.
- OWASP Authentication Cheat Sheet (https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html):
  on an email change, a notification-only message to the current address and a
  confirmation to the new one; an authenticated session "before adding or removing
  linked identities".
- GitHub sudo mode (https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/sudo-mode,
  SUMMARY): deleting the account, changing an email and creating tokens ask again,
  for two hours; passkey, security key, authenticator code, password or emailed code,
  not SMS. WCAG 2.2 SC 3.3.8 (AA): a memorised-password step needs an alternative
  (https://www.w3.org/TR/WCAG22/).
- GOV.UK warning button (https://design-system.service.gov.uk/components/button/):
  "Only use warning buttons for actions with serious destructive consequences that
  cannot be easily undone", after "an additional step" using a different button; do
  not rely on red alone. NN/g (https://www.nngroup.com/articles/confirmation-dialog/,
  SUMMARY): confirm serious actions only, name the consequence ("Delete file", "Keep
  file"), provide undo. WCAG SC 3.3.4 (AA): deleting user data must be reversible,
  checked or confirmed.
- Deleting. GitHub: "Back up your account data" first, then type the username or
  email and a phrase; "GitHub cannot restore your content"
  (https://docs.github.com/en/account-and-profile/how-tos/account-management/deleting-your-personal-account).
  Apple HIG (https://developer.apple.com/design/human-interface-guidelines/managing-accounts):
  "delete it, not just deactivate it", consider scheduled deletion with an immediate
  option, "tell people when account deletion will complete".
- **GDPR** (http://publications.europa.eu/resource/celex/32016R0679, OJ L 119,
  4.5.2016). Art. 20(1): the data subject "shall have the right to receive the
  personal data concerning him or her, which he or she has provided to a controller,
  in a structured, commonly used and machine-readable format", where processing rests
  on consent or contract and is automated. Art. 17(1): erasure "without undue delay"
  on listed grounds. Art. 2(2)(c) excludes "a purely personal or household
  activity". Whether an instance's operator is a controller depends on who its users
  are; ADR-0014 says anyone can register.

## 7. Personal access tokens

- GitHub fine-grained tokens
  (https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens):
  name, optional description, resource owner, repository access, per-permission
  access ("choose the minimal"). Expiry defaults to 30 days; "Infinite lifetimes are
  allowed but may be blocked" by an owner's policy; the pre-fill takes 1 to 366 days
  or `none`; 50 tokens at most. An organisation's default maximum is 366 days
  (https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization).
  A token unused for a year is revoked and an expired one "cannot be restored"
  (https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/token-expiration-and-revocation).
  "No expiration" arrived 18 Oct 2024, and policies apply when tokens are "created,
  regenerated, or used"
  (https://github.blog/changelog/2024-10-18-new-pat-rotation-policies-preview-and-optional-expiration-for-fine-grained-pats/).
- Shown once: Stripe says "Save the key value. You can't retrieve it later", with a
  name and a note per key (https://docs.stripe.com/keys). Linear: Read, Write, Admin,
  Create issues, Create comments, limited to teams
  (https://linear.app/docs/api-and-webhooks, SUMMARY).
- ASVS 5.0.0: 13.3.4 (L3) secrets "configured to expire and be rotated"; 10.4.9 (L2)
  tokens "can be revoked by an authorized user" in the authorization server's UI.
  Neither says how to display lifetime or last use.

## 8. What Khipu has today, against this

**Matches.** A title and no hero on `TITLE_ROUTES`, behind one door (HIG and
`docs/concepts/design.md` § 4 agree). Email changes only after verification; the password is reset
by emailed link, never typed in the app; Google linking forces a fresh login
(`lib/auth/link-google.ts`). The last sign-in method cannot be removed, enforced in
the Service and explained in words. Two-factor is on, not set up or unknown, with a
reason, like "A figure that is not there says why". Tokens: named, four expiries and
no "never" (inside GitHub's 366-day cap), scoped permissions, last used, shown once,
revoke, and a per-token audit of changes that none of the products read show.

**Diverges.**

1. Security is split over two cards, and "Sign-in details" holds name, email,
   password and two-factor. Passkeys already moved out of the two-factor list
   (`services/account.ts`), so one concept sits in two places.
2. Provider vocabulary reaches the reader: "Held by Auth0, not by Khipu", "Auth0
   Guardian", notices naming "machine-to-machine", `read:users`,
   `read:authentication_methods` and `AUTH0_DOMAIN`. `SignInMethods` is clean and
   tested for it; `AccountCard` is not.
3. Passkey rows show device name and date added, not last used, provider or backup
   state, though Auth0 returns them.
4. No re-authentication before an email change, a passkey or factor removal or token
   creation (none found in `services/account.ts`, `app/account/actions.ts`,
   `lib/auth/`). Whether the old address is told of an email change was not checked.
5. No sessions list, export, deletion or billing; `docs/roadmap.md` § 3.4 calls export
   "not a feature".
6. By hand count the first card's resting copy is about 140 words against the 160
   budget (not measured).
7. A `SUB_NAVS` entry for `/account` would be drawn nowhere: `SectionRail` draws
   submenus only under a rail row, and `ACCOUNT_SECTION` says "The rail must not
   draw Account".

## 9. Recommendations

Ranked by value over cost.

1. **Merge the two security cards into one "Security" section** beside a separate
   "Profile" (display name). Inside: "How you sign in" (passkeys, Google, email codes,
   password) and "Second step" (authenticator app, security key, recovery code).
   Email goes under Security because email codes sign people in (ADR-0014), as at
   Apple. *Sections 2, 3.* Page contract: title-only route kept; the words in item 3
   must come out first. No rule change.
2. **One status line at the top of Security, with its reason**: whether a second way
   in exists and a second step is set. Google's shield, stating its condition.
   *Section 3.* A sentence is not a figure, so the figure audit does not bind it,
   but "a figure that is not there says why" does; about 25 words of the budget.
3. **Remove provider vocabulary from reader-facing copy.** Move owner diagnostics
   (machine client, scopes, `AUTH0_DOMAIN`) to Settings, which is owner-first, or
   behind a disclosure (conditional copy is outside the word budget, ADR-0001); drop
   "Auth0 Guardian" and the 37-word password paragraph. *NIST § 8, FIDO.* No rule
   change.
4. **Ask for a recent sign-in before sensitive changes** (email, adding or removing
   a sign-in method or second step, creating a token) with the `prompt=login`
   mechanism Google linking already uses, and tell the old address about an email
   change. *ASVS 7.5.1, 7.4.3, NIST § 4.1.2, OWASP.* ADR-0010 already makes these
   session-only; no rule change.
5. **Upgrade the passkey row**: last used, provider from AAGUID (display only, never
   the word "AAGUID"), "this device only" or "syncs", rename within Auth0's 20
   characters, a confirmed removal that says what survives on the device. Consider
   `signalAllAcceptedCredentials` after removal, once checked against the
   relying-party domain chosen in ADR-0014. *Section 4.*
6. **Billing: call it "Billing"**, not "Subscription(s)" or bare "Plan". One summary
   row (plan, next charge or a withheld reason); hand off payment method, invoices
   and cancellation to Stripe through an authenticated portal session with a
   `return_url`, using the `subscription_cancel` flow with the consequence stated
   first. Render it only when auth is on and billing is configured, as
   `SignInMethods` does for `authEnabled`. Ask a lawyer about the cancellation button
   before launch. *Section 5.* A summary row, not a hero; as a `Stat` it falls under
   the figure audit and needs a `withheld` reason.
7. **A sessions list, then "Your data" last**: export first, delete second, in
   Apple's, Google's and GitHub's order, with GOV.UK's two-step confirmation. Ship
   no delete without export and say nothing until export exists (`docs/roadmap.md`
   § 3.4). Not "Data & privacy": `/privacy` is already the public policy.
   *ASVS 7.5.2, GDPR Art. 20.* Each addition must stay under the 160-word budget and
   3.5-screen ceiling.
8. **Plan the move from one page to readings, and trigger it on a measurement** (a
   fourth long section, or the scroll ceiling); until then one page with headings.
   *Section 1.* **This needs a rule changed.** The rail draws readings only under a
   row, and `ACCOUNT_SECTION` plus ADR-0001 keep Account out of it. The smallest
   amendment: the rail shows the readings of the route you are on even without a
   row, so the avatar stays the only door. The alternative is a rail row, which undoes
   `docs/concepts/design.md` § 4. Either way no tabs and no in-page switcher: `docs/agents/navigation.md`
   calls a third navigation "the thing to refuse". Each reading needs its own line in
   the smoke `PAGES` list and its own word count.
9. **Keep the tokens section.** It meets or exceeds GitHub's and Stripe's patterns;
   move it after Security, leave the name.

Suggested order at seven: Profile, Security, Sessions, Access tokens, Billing, Your
data. Measure with `npm run screens` before choosing one page or readings.

## 10. Not found, or not read

- **Material Design 3** and `m2.material.io` settings guidance: client-rendered; the
  fetch returned only a title.
- **GOV.UK** has a "Create accounts" pattern; I found no "manage your account" one.
  **NN/g**: nothing on account-settings pages that I could find.
- **passkeys.dev/docs/ux-guidelines/** is a 404; FIDO's patterns now live at
  passkeycentral.org (301 from fidoalliance.org). The AAGUID and management articles
  are Google's, on web.dev.
- **GitHub**: the token list's "last used" column and "shown once" are not in the
  docs read; regenerate is evidenced only by the changelog sentence. **Linear,
  Vercel**: token expiry and shown-once behaviour not on the pages read.
- **NIST, OWASP**: no guidance on displaying a token's lifetime or last use.
- **Auth0**: whether it fills `aaguid` for every provider, whether its Management API
  lists sessions, and whether it notifies the old address on an email change.
- **Measurement**: no page was rendered; the word count in section 8 is by hand.
