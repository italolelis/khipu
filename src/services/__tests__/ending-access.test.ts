import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createAuthenticate, type Auth0Verifier } from "@/api/authenticate";
import { createDispatcher } from "@/api/dispatch";
import { handlers } from "@/api/handlers";
import { loadSpec } from "@/api/spec";
import { callApi } from "@/api/__tests__/harness";
import { credentialEnded } from "@/lib/auth/access";
import { globalScope, scopeFor } from "@/lib/scope";
import {
  changeEmail, management, removeTwoFactor, requestPasswordReset, signOutEverywhere,
} from "@/services/account";
import { removeSignInMethod } from "@/services/sign-in-methods";
import { createToken } from "@/services/tokens";
import { sessionContext, type Ctx } from "@/services/operation";
import type { SignInProof } from "@/lib/auth/recent-sign-in";

/* ---------------------------------------------------------------------------
   ENDING ACCESS ENDS IT (ADR-0040), at the Service seam and the API's door.

   Before this, every account-security change left the credentials an intruder
   already held exactly as they were: a copied session cookie kept resolving for
   up to three days, an Auth0 access token until its own expiry, and a Personal
   Access Token minted from a borrowed session for up to a year. The owner was
   told "removed" each time. So each change below is made, and then each kind of
   credential issued BEFORE it is tried, and must fail; one issued after must not.
   Auth0 is replaced (`management`) and nothing reaches it.
--------------------------------------------------------------------------- */

const { shared } = globalScope();
const real = { ...management };
const made: string[] = [];
const now = () => Math.floor(Date.now() / 1000);
const RECENT = (): SignInProof => ({ auth: "on", signedInAt: now() });

afterEach(() => { Object.assign(management, real); });
after(async () => { for (const id of made) await shared.identities.remove(id); });

const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const ISSUER = "https://tenant.example.invalid/";
const AUDIENCE = "https://api.khipu.test";
const verifier: Auth0Verifier = {
  issuer: ISSUER, audience: AUDIENCE,
  keys: createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" }] }),
};
const via = createDispatcher({ spec: loadSpec(), handlers, authenticate: createAuthenticate({ auth0: () => verifier }) });

const bearer = (sub: string, iat: number) =>
  new SignJWT({ scope: "khipu.read", azp: "client-abc" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" }).setSubject(sub).setIssuer(ISSUER).setAudience(AUDIENCE)
    .setIssuedAt(iat).setExpirationTime(now() + 600).sign(privateKey);

/** A read through the API's own door, with this bearer: the same 401 a stolen credential would meet. */
const asBearer = async (token: string): Promise<"ok" | "refused"> => {
  const r = await callApi("GET", "/api/accounts", { headers: { authorization: `Bearer ${token}` }, via });
  if (r.status === 401) return "refused";
  assert.equal(r.status, 200, `an unexpected ${r.status}`);
  return "ok";
};

type Owner = { id: string; db: string; google: string; ctx: Ctx };

/** An owner who signs in with a password (and passkeys) and with Google, both on one verified address. */
async function owner(): Promise<Owner> {
  const email = `${randomUUID()}@example.invalid`;
  const created = await shared.identities.create({ email });
  made.push(created.id);
  const db = `auth0|${randomUUID()}`;
  const google = `google-oauth2|${randomUUID()}`;
  await shared.identities.attach(created.id, { sub: db, email, emailVerified: true });
  await shared.identities.attach(created.id, { sub: google, email, emailVerified: true });
  Object.assign(management, {
    authEnabled: () => true,
    enabled: () => true,
    getUser: async () => ({ email }),
    updateEmail: async () => ({}),
    sendPasswordReset: async () => undefined,
    listAuthMethods: async () => [
      { id: "pw", type: "password" }, { id: "pk1", type: "passkey" },
      { id: "totp1", type: "totp" }, { id: "key1", type: "webauthn-roaming" },
    ],
    deleteAuthMethod: async () => undefined,
  });
  return { id: created.id, db, google, ctx: sessionContext(scopeFor(created.id)) };
}

/** Every account-security change, made from the owner's own (recent, password) session. */
const CHANGES: Record<string, (o: Owner) => Promise<unknown>> = {
  "removing a sign-in method": (o) =>
    removeSignInMethod(o.ctx, { sub: o.db, key: `identity:${o.google}`, signIn: RECENT() }),
  "removing a passkey": (o) =>
    removeSignInMethod(o.ctx, { sub: o.db, key: `passkey:${o.db}:pk1`, signIn: RECENT() }),
  "removing a second factor": (o) =>
    removeTwoFactor(o.ctx, { sub: o.db, methodId: "key1", signIn: RECENT() }),
  "changing the email": (o) =>
    changeEmail(o.ctx, { sub: o.db, email: `${randomUUID()}@example.invalid`, signIn: RECENT() }),
  "resetting the password": (o) => requestPasswordReset(o.ctx, { sub: o.db }),
  "signing out everywhere": (o) => signOutEverywhere(o.ctx),
};

for (const [change, make] of Object.entries(CHANGES)) {
  test(`${change.toUpperCase()} ENDS EVERY CREDENTIAL ISSUED BEFORE IT: the session, the access token, the PATs`, async () => {
    const o = await owner();
    const before = now() - 60;
    const pat = await createToken(o.ctx, { name: "agent", permissions: ["khipu.read"], signIn: RECENT() });
    const oldJwt = await bearer(o.db, before);
    /* Each works until the change: otherwise the refusals below prove nothing. */
    assert.equal(await credentialEnded(o.db, before), false);
    assert.equal(await asBearer(oldJwt), "ok");
    assert.equal(await asBearer(pat.secret), "ok");

    await make(o);

    assert.equal(await credentialEnded(o.db, before), true, "a session from before is ended");
    assert.equal(await asBearer(oldJwt), "refused", "an access token from before is refused");
    assert.equal(await asBearer(pat.secret), "refused", "the PAT is revoked");

    /* Signing in again afterwards is how the owner carries on. */
    const later = now() + 1;
    assert.equal(await credentialEnded(o.db, later), false, "a session signed in after it stands");
    assert.equal(await asBearer(await bearer(o.db, later)), "ok", "an access token issued after it stands");

    const log = await scopeFor(o.id).store.audit.list(20);
    assert.ok(log.some((r) => r.operation === "recordAccountChange"), "the change is in the audit log");
    assert.ok(log.some((r) => r.operation === "revokeAllTokens"), "and so is the revocation of the tokens");
  });
}

test("AN ACCESS TOKEN WITH NO iat CANNOT SHOW IT POSTDATES THE CUTOFF, SO IT IS REFUSED ONCE THERE IS ONE", async () => {
  const o = await owner();
  const noIat = await new SignJWT({ scope: "khipu.read" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" }).setSubject(o.db).setIssuer(ISSUER).setAudience(AUDIENCE)
    .setExpirationTime(now() + 600).sign(privateKey);
  assert.equal(await asBearer(noIat), "ok", "with nothing ended, nothing changes");
  await signOutEverywhere(o.ctx);
  assert.equal(await asBearer(noIat), "refused");
});
