# Encryption — the decision, and what it does not buy

Khipu holds bank API keys and a complete transaction history. This is the
record of what is encrypted, against whom, and — the part that is usually
missing — what the design explicitly fails to protect against.

## The threat we are designing against

**A compromised or malicious server.** Not XSS, not malware on the user's
laptop, not a subpoena to a bank. One threat, named, so the claims stay
honest.

That choice is not arbitrary. Vendors who have done this seriously enumerate
the two separately rather than collapsing them:

- 1Password's *Beware of the leopard* appendix lists "Compromised Server" and
  "Malicious TLS Connection" (A.1) apart from "Malicious Client" (A.8) and
  "Malicious Processes on Your Devices" (A.10) — all acknowledged, none
  mitigated.
- Proton Mail's threat model has a section for an unauthorised backdoor on
  their servers and a separate one for MITM, and states plainly that it "does
  not and can not guard against a compromise of a user's machine".
- The ETH Zürich reviews of Bitwarden and 1Password (both published Feb 2026)
  used a *fully malicious server* model — "it can deviate arbitrarily from its
  expected behaviour". Bitwarden accepted three of ten findings as intentional
  design decisions.

## Where the data sits: the database server is a component

Production runs on Postgres (ADR-0004), so the stored credentials and the whole
transaction history sit in a database **server**, a separate process that the app
reaches over the network, rather than in a file beside the app. The components
the threat model has to name are therefore: the browser, the app, the database
server, and the key.

What moving off a local file does **not** change:

- **The key still sits beside the app.** `KHIPU_KEY` / `KHIPU_KEYFILE` are read by
  the app process, so anyone holding the app's environment or filesystem holds the
  key and can decrypt every stored credential. The ciphertext is in the database;
  the key is not, which defends against a stray copy of the *database* (a dump, a
  leaked backup) and not against the app host.
- **The server reading is still the threat.** Whoever controls the app, or the
  database plus the key, reads everything. Envelope encryption below changes
  that for rotation and shredding, not for trust.

What it **does** change, in the worse direction:

- **There is a network hop.** Between the app and Postgres the data crosses
  whatever network joins them. **TLS to the database and encryption of the
  database at rest are not in scope** of the move (khipu-private#135, Out of Scope): the
  connection is as protected as the network it runs on, and a disk or a dump of
  the database holds the transaction history in the clear. Only the stored
  *credentials* are encrypted at rest.
- **A dump is a copy of everything.** Anyone who can run `pg_dump` has the full
  history, which a local file only offered to whoever could read the home
  directory. The database password (`DATABASE_PASSWORD_FILE`) is now a second
  secret, and the compose password is a throwaway for a loopback container.

## What is decided

| | |
|---|---|
| **Root of trust** | A passphrase, stretched with Argon2id. Not the passkey. |
| **Convenience unlock** | A WebAuthn PRF passkey, wrapping a *second copy* of the same DEK. |
| **Recovery** | A printed 128-bit code, wrapping a third copy. |
| **Structure** | One DEK. Every method wraps it. Losing a method loses nothing. |

```
DEK (random 256-bit, generated in the browser, never leaves it)
  ├─ wrapped by Argon2id(passphrase)        ← root, always present
  ├─ wrapped by HKDF(PRF from passkey A)    ← convenience
  ├─ wrapped by HKDF(PRF from passkey B)
  └─ wrapped by HKDF(printed recovery code)
```

Argon2id parameters follow OWASP: minimum m=19 MiB, t=2, p=1. Use
`@noble/hashes` (audited, zero dependencies) in a Web Worker.

Schema consequence: `users.wrappedDek` becomes
`user_keys(userId, method, wrappedDek)`.

### Why the passkey is not the root

A WebAuthn Level 3 spec co-editor published *"Do not use Passkeys' PRF
extension to derive encryption keys for data"* in February 2026. The argument
is not cryptographic, it is that users believe passkeys are login tools and
delete them, and no credential manager warns that deletion destroys data.

There is also a shipped precedent: on iOS 18.0–18.3 / macOS 15.0–15.3 the same
credential with the same salt returned **different** PRF output over hybrid
(cross-device QR) than locally. Apple confirmed the bug in Feb 2025 and fixed
it in 18.4. Users who encrypted on an affected version could not decrypt after
upgrading, with no migration path. A single April 2026 forum report claims it
still reproduces on iOS 26.3.1 — unverified, but the point stands: PRF is
stable enough to be a convenience, not stable enough to be the only copy.

Two implementation traps, both silent:

- **UV changes the output.** CTAP2 holds two secrets per credential
  (`credWithUV` / `credWithoutUV`). Always pin `userVerification: "required"`,
  or the same passkey yields a different key and the data looks corrupt.
- **Strip `getClientExtensionResults()` before posting to any server.** It
  happens to serialise to `{}` today because `ArrayBuffer` does, which is luck,
  not design.

Auth0 is orthogonal to all of this. The PRF plaintext is negotiated between
browser and authenticator under an ECDH shared secret; the relying party never
holds the key to it, so no IdP could surface it even in principle. We register
our own credential rather than piggybacking Auth0's, because Auth0's RP ID is
tenant configuration and changing it invalidates every passkey.

## What this does NOT buy — say so, in the UI too

**Envelope encryption does not stop the server reading anything.** Master key
plus database is still everything. What it buys is key rotation without
re-encrypting data, crypto-shredding a user by destroying one wrapped DEK, and
the option of moving the KEK into a KMS later without touching stored
ciphertext. Operational wins, not a change of threat model.

**A non-extractable `CryptoKey` is not XSS resistance.** This is the claim most
worth killing, because it is the one most often made.

Ryan Sleevi (Chrome, WebCrypto) on
[w3c/webcrypto#269](https://github.com/w3c/webcrypto/issues/269#issuecomment-898711902),
Aug 2021:

> if one has a `CryptoKey` object, then the spec today already guarantees they
> have access to an oracle that they can perform arbitrary operations on, but
> they cannot recover the raw key. However, it also holds that because a
> `CryptoKey` is by-design structured clonable, it means that if you have
> access to an oracle in one origin, you can always exfiltrate that oracle to
> another origin by virtue of `postMessage` and friends.

So non-extractability stops the raw bytes leaving, and does not stop the *key*
being used, or even the handle being shipped cross-origin. The W3C spec itself
says implementations need not zeroise key material and it may persist to disk.

The defensible claim is the small one: it prevents casual inspection via
DevTools and IndexedDB, and raises cost. Nothing in Khipu's UI may imply more.

**Trust on first use.** Non-extractability is only as good as the
server-delivered code that generated the key — malicious code can simply set
`extractable: true` before generation. This loops straight back to the
malicious-server question and has no answer within the browser.

**Third-party JavaScript is the realistic delivery vector.** Polyfill.io
(June 2024) injected malware into >100k sites, including the World Economic
Forum's. Subresource Integrity would **not** have caught it, because the
payload varied by user agent and time of day and suppressed itself for admin
users. The mitigation is to ship no third-party script on any page that
touches key material — not SRI.

Binary/code transparency is the only real answer to server-delivered crypto
code, and it is not something we can build; the missing pieces are code signing
and public-key transparency.

## Sequencing

1. Passphrase envelope first, shipped and used. It is the recovery path
   regardless, so it is never wasted work.
2. Passkey PRF second, as an additional wrapped copy. Then every browser and
   authenticator quirk degrades to typing a passphrase rather than to data
   loss.
3. Migration: decrypt the existing `data/.keyfile` server-side once, re-encrypt
   client-side, destroy the keyfile.

The permanent cost is a data-loss failure mode that does not exist today. That
is the trade, stated plainly, and it is why the recovery code is not optional.
