#!/usr/bin/env tsx
/**
 * Turn on two-factor authentication, tenant-wide.
 *
 *   npm run auth0:mfa -- --dry     # show what would change
 *   npm run auth0:mfa              # enable the factors
 *   npm run auth0:mfa -- --enforce # ...and require it at every login
 *
 * WHICH FACTORS, AND WHY NOT SMS.
 *
 * Enabled: a passkey on the device, an authenticator app, and recovery codes.
 * NOT enabled: SMS, and this is deliberate. A one-time code by text is
 * defeated by a SIM swap, which is a phone-shop social-engineering problem
 * rather than a computing one and is the documented route into a long list of
 * drained accounts. Offering it beside a passkey invites people to pick the
 * weak one, and an app holding live bank credentials should not offer it at
 * all. NIST deprecated SMS as an out-of-band authenticator in 2016.
 *
 * RECOVERY CODES ARE NOT OPTIONAL HERE. Required MFA plus a lost phone plus no
 * recovery code equals an account nobody can reach — not the user, and not an
 * operator, because the whole point is that we cannot impersonate them. The
 * code is shown once, at enrolment.
 *
 * --enforce is a separate flag on purpose. Enabling factors is reversible and
 * affects nobody; requiring them changes the next login for every existing
 * user, and a flag you have to type is a fair amount of friction for that.
 */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

const DRY = process.argv.includes("--dry");
const ENFORCE = process.argv.includes("--enforce");

/** Guardian factor names, exactly as the API spells them. */
const FACTORS = [
  { name: "webauthn-platform", why: "Face ID / Touch ID / Windows Hello — phishing-resistant" },
  { name: "otp", why: "Authenticator app (TOTP) — works offline, no phone number" },
  { name: "recovery-code", why: "One-time escape hatch. Without it, a lost phone is a lost account" },
] as const;

const DOMAIN = process.env.AUTH0_DOMAIN;
const ID = process.env.AUTH0_SETUP_CLIENT_ID;
const SECRET = process.env.AUTH0_SETUP_CLIENT_SECRET;

if (DRY) {
  console.log("\n  Would enable:");
  for (const f of FACTORS) console.log(`    ${f.name.padEnd(20)} ${f.why}`);
  console.log(`\n  Would NOT enable: sms, email — both interceptable, see the comment above.`);
  console.log(`  Policy: ${ENFORCE ? "all-applications (REQUIRED at every login)" : "left unchanged"}\n`);
  process.exit(0);
}

if (!DOMAIN || !ID || !SECRET) {
  console.error(
    "Missing AUTH0_DOMAIN, AUTH0_SETUP_CLIENT_ID or AUTH0_SETUP_CLIENT_SECRET.\n" +
    "This uses the temporary setup client, not the app's own credentials.",
  );
  process.exit(1);
}

const api = `https://${DOMAIN}/api/v2`;

const tokenRes = await fetch(`https://${DOMAIN}/oauth/token`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    grant_type: "client_credentials", client_id: ID, client_secret: SECRET, audience: `${api}/`,
  }),
});
if (!tokenRes.ok) {
  console.error(`✗ token (${tokenRes.status}): ${await tokenRes.text()}`);
  process.exit(1);
}
const { access_token } = await tokenRes.json() as { access_token: string };
const auth = { authorization: `Bearer ${access_token}`, "content-type": "application/json" };

let failed = false;
for (const f of FACTORS) {
  const res = await fetch(`${api}/guardian/factors/${f.name}`, {
    method: "PUT", headers: auth, body: JSON.stringify({ enabled: true }),
  });
  if (res.ok) {
    console.log(`  ✓ ${f.name}`);
  } else {
    failed = true;
    console.error(`  ✗ ${f.name} → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}

if (ENFORCE) {
  // Policies are a whole-array PUT, not a merge. Sending ["all-applications"]
  // replaces whatever was there, which is what we want and is also why this is
  // printed rather than done quietly.
  const res = await fetch(`${api}/guardian/policies`, {
    method: "PUT", headers: auth, body: JSON.stringify(["all-applications"]),
  });
  if (res.ok) console.log(`  ✓ policy: required at every login`);
  else {
    failed = true;
    console.error(`  ✗ policy → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
} else {
  const current = await fetch(`${api}/guardian/policies`, { headers: auth });
  const policies = current.ok ? await current.json() as string[] : [];
  console.log(`  · policy unchanged: ${policies.length ? policies.join(", ") : "none (2FA is opt-in)"}`);
  console.log(`    re-run with --enforce to require it`);
}

if (failed) process.exit(1);

console.log(
  `\n  Next login will ask you to enrol.\n` +
  `  SAVE THE RECOVERY CODE IT SHOWS YOU — it is displayed once, and with MFA\n` +
  `  required there is no other way back into the account.\n`,
);
