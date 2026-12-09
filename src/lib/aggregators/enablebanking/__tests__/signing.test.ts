import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { applicationToken, generateApplicationKey, rs256Signer } from "../signing";

/* ---------------------------------------------------------------------------
   The application token, against the vendor's published contract
   (enablebanking.com/docs/api/reference/ § JWT format and signature):
   header `typ: JWT`, `alg: RS256`, `kid: <application id>`; body `iss:
   enablebanking.com`, `aud: api.enablebanking.com`, `iat`, `exp`, and a lifetime
   of at most 86400 seconds, "tokens created with longer TTL are not accepted".

   The signature is checked with the PUBLIC half and node's own verifier, so the
   test does not recompute the token the way the code does.
--------------------------------------------------------------------------- */

const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/* One key for the file: RSA-3072 generation takes long enough to notice. */
const key = generateApplicationKey();

test("a generated application key is RSA-3072, private half PKCS#8, public half SPKI", () => {
  assert.match(key.privateKeyPem, /^-----BEGIN PRIVATE KEY-----/);
  assert.match(key.publicKeyPem, /^-----BEGIN PUBLIC KEY-----/);
  const signer = rs256Signer(key.privateKeyPem);
  assert.equal(signer.algorithm, "RS256");
  assert.equal(signer.keyType, "RSA-3072");
});

test("the token carries the vendor's header and claims, and verifies with the public half", () => {
  const signer = rs256Signer(key.privateKeyPem);
  const now = Date.UTC(2026, 11, 9, 12, 0, 0);
  const token = applicationToken(signer, "app-0000", { now: () => now, ttlSeconds: 3600 });
  const [h, b, s] = token.split(".");

  assert.deepEqual(decode(h), { typ: "JWT", alg: "RS256", kid: "app-0000" });
  assert.deepEqual(decode(b), {
    iss: "enablebanking.com",
    aud: "api.enablebanking.com",
    iat: 1_796_817_600,
    exp: 1_796_821_200,
  });

  const ok = createVerify("RSA-SHA256").update(`${h}.${b}`).verify(key.publicKeyPem, Buffer.from(s, "base64url"));
  assert.equal(ok, true);
});

test("a lifetime over 24 hours is refused before it is sent, since the vendor rejects it", () => {
  const signer = rs256Signer(key.privateKeyPem);
  assert.throws(() => applicationToken(signer, "app-0000", { ttlSeconds: 86_401 }), /24 hours/);
  assert.throws(() => applicationToken(signer, "app-0000", { ttlSeconds: 0 }), /positive/);
});

test("a key below RSA-3072, or not RSA at all, is refused", () => {
  const small = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.throws(() => rs256Signer(String(small)), /3072/);
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.throws(() => rs256Signer(String(ec)), /RSA/);
});
