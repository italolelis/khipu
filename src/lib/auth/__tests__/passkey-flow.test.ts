import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addPasskey, alreadyOffered, classifyPasskeyError, conditionalSignIn, detectCapability, markOffered,
  OFFER_KEY, PASSKEY_MESSAGE, signInWithPasskey, type PasskeyClient, type PasskeyProblem,
} from "@/lib/auth/passkey-flow";

/* ---------------------------------------------------------------------------
   The passkey steps (khipu-private#309), with the SDK's client, `fetch` and the browser's
   credential store all stubbed. No test reaches Auth0 or a real authenticator.
--------------------------------------------------------------------------- */

const buf = (...bytes: number[]) => new Uint8Array(bytes).buffer;
/** What `navigator.credentials` returns: the buffers `serializeCredential` reads. */
const assertion = {
  id: "cred-1", rawId: buf(1, 2, 3), type: "public-key", authenticatorAttachment: "platform",
  response: { clientDataJSON: buf(4), authenticatorData: buf(5), signature: buf(6), userHandle: null },
  getClientExtensionResults: () => ({}),
};
const attestation = { ...assertion, response: { clientDataJSON: buf(4), attestationObject: buf(7) } };

function domError(name: string, message: string) {
  return Object.assign(new Error(message), { name });
}

/* --------------------------- capability detection --------------------------- */

test("capability: conditional when the browser says so, a button when it only has WebAuthn, none without", async () => {
  assert.equal(await detectCapability({ PublicKeyCredential: { isConditionalMediationAvailable: async () => true } }), "conditional");
  assert.equal(await detectCapability({ PublicKeyCredential: { isConditionalMediationAvailable: async () => false } }), "button");
  assert.equal(await detectCapability({ PublicKeyCredential: {} }), "button", "an older browser has no such method");
  assert.equal(await detectCapability({ PublicKeyCredential: { isConditionalMediationAvailable: async () => { throw new Error("no"); } } }), "button");
  assert.equal(await detectCapability({}), "none");
  assert.equal(await detectCapability(undefined), "none");
});

/* ------------------------------ plain-word errors ------------------------------ */

for (const [name, err, want] of [
  ["closed the prompt", domError("NotAllowedError", "The operation either timed out or was not allowed"), "cancelled"],
  ["aborted", domError("AbortError", "aborted"), "cancelled"],
  ["no WebAuthn", { error: "webauthn_not_supported", message: "WebAuthn is not supported in this browser" }, "not-supported"],
  ["Auth0 does not know the passkey", { error: "invalid_grant", error_description: "Unknown credential" }, "nothing-saved"],
  ["offline", { error: "client_error" }, "unreachable"],
  ["anything else", new Error("boom"), "failed"],
] as [string, unknown, PasskeyProblem][]) {
  test(`error: ${name} is "${want}"`, () => assert.equal(classifyPasskeyError(err), want));
}

test("every problem has a message in plain words that says what to do next", () => {
  for (const [problem, message] of Object.entries(PASSKEY_MESSAGE)) {
    assert.match(message, /\b(try again|use a code|add a passkey|sign in again)\b/i, problem);
    assert.doesNotMatch(message, /webauthn|credential|authenticat|assertion|NotAllowed/i, `${problem} leaks jargon`);
  }
});

test("a refusal to add a passkey until the person signs in again is told as exactly that (khipu-private#327)", () => {
  /* What the SDK's client throws when `proxy.ts` refuses the enrolment challenge. */
  const refused = Object.assign(new Error("For your security, sign in again"), { error: "reauth_required" });
  assert.equal(classifyPasskeyError(refused), "sign-in-again");
});

/* ----------------------------- the button (SDK login) ----------------------------- */

const noClient: PasskeyClient = {
  login: async () => {}, enrollmentChallenge: async () => { throw new Error("unused"); }, enrollmentVerify: async () => { throw new Error("unused"); },
};

test("button: signs in through the SDK's passkey login", async () => {
  let calls = 0;
  assert.deepEqual(await signInWithPasskey({ ...noClient, login: async () => { calls++; } }), { ok: true });
  assert.equal(calls, 1);
});

test("button: a cancelled prompt and a missing browser feature are named", async () => {
  const cancel = await signInWithPasskey({ ...noClient, login: async () => { throw { error: "webauthn_error", message: "The operation either timed out or was not allowed" }; } });
  assert.deepEqual(cancel, { ok: false, problem: "cancelled" });
  const none = await signInWithPasskey({ ...noClient, login: async () => { throw { error: "webauthn_not_supported", message: "WebAuthn is not supported in this browser" }; } });
  assert.deepEqual(none, { ok: false, problem: "not-supported" });
});

/* --------------------------- conditional sign-in --------------------------- */

const challengeBody = {
  authSession: "sess-1",
  authnParamsPublicKey: { challenge: "AQID", rpId: "khipu.example.com", userVerification: "preferred", timeout: 60000 },
};

function stubFetch(answers: Record<string, { status?: number; body?: unknown }>) {
  const calls: { url: string; body: unknown }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a = answers[url];
    if (!a) throw new Error(`no answer for ${url}`);
    const status = a.status ?? 200;
    return { ok: status < 300, status, json: async () => a.body ?? {} };
  }) as unknown as typeof fetch;
  return { fn, calls };
}

test("conditional: asks the browser with mediation 'conditional' and the relying party Auth0 chose, then opens the session", async () => {
  const { fn, calls } = stubFetch({ "/auth/passkey/challenge": { body: challengeBody }, "/auth/passkey/get-token": { status: 204 } });
  const seen: CredentialRequestOptions[] = [];
  const controller = new AbortController();
  const result = await conditionalSignIn({
    fetch: fn, signal: controller.signal,
    credentials: { get: async (o) => { seen.push(o!); return assertion as unknown as Credential; }, create: async () => null },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(seen[0]!.mediation, "conditional");
  assert.equal(seen[0]!.signal, controller.signal);
  assert.equal(seen[0]!.publicKey!.rpId, "khipu.example.com");
  assert.deepEqual([...new Uint8Array(seen[0]!.publicKey!.challenge as ArrayBuffer)], [1, 2, 3], "the base64url challenge became bytes");
  const token = calls[1]!.body as { authSession: string; authResponse: { id: string; rawId: string; response: { signature: string } } };
  assert.equal(token.authSession, "sess-1");
  assert.equal(token.authResponse.id, "cred-1");
  assert.equal(token.authResponse.rawId, "AQID", "bytes went back as base64url");
  assert.equal(token.authResponse.response.signature, "Bg");
});

test("conditional: leaving the page ends the wait as 'cancelled', and nothing is sent to open a session", async () => {
  const { fn, calls } = stubFetch({ "/auth/passkey/challenge": { body: challengeBody } });
  const result = await conditionalSignIn({
    fetch: fn,
    credentials: { get: async () => { throw domError("AbortError", "The operation was aborted."); }, create: async () => null },
  });
  assert.deepEqual(result, { ok: false, problem: "cancelled" });
  assert.deepEqual(calls.map((c) => c.url), ["/auth/passkey/challenge"]);
});

test("conditional: Auth0 refusing the passkey is 'nothing saved', and a dead network is 'unreachable'", async () => {
  const refuse = stubFetch({ "/auth/passkey/challenge": { body: challengeBody }, "/auth/passkey/get-token": { status: 400, body: { error: "invalid_grant", error_description: "Unknown credential" } } });
  const creds = { get: async () => assertion as unknown as Credential, create: async () => null };
  assert.deepEqual(await conditionalSignIn({ fetch: refuse.fn, credentials: creds }), { ok: false, problem: "nothing-saved" });
  const offline = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
  assert.deepEqual(await conditionalSignIn({ fetch: offline, credentials: creds }), { ok: false, problem: "unreachable" });
});

/* ------------------------------- add a passkey ------------------------------- */

const enrolChallenge = {
  authenticationMethodId: "am-1", authSession: "sess-2",
  authnParamsPublicKey: {
    challenge: "AQID", rp: { id: "khipu.example.com", name: "khipu.example.com" },
    user: { id: "BAU", name: "ana@example.com", displayName: "Ana" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  },
};

test("add: creates the passkey from Auth0's challenge, then confirms it with the same session", async () => {
  const verified: unknown[] = [];
  const made: CredentialCreationOptions[] = [];
  const client: PasskeyClient = {
    ...noClient,
    enrollmentChallenge: async () => enrolChallenge as never,
    enrollmentVerify: async (o) => { verified.push(o); return {} as never; },
  };
  const result = await addPasskey(client, { get: async () => null, create: async (o) => { made.push(o!); return attestation as unknown as Credential; } });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual([...new Uint8Array(made[0]!.publicKey!.user.id as ArrayBuffer)], [4, 5]);
  const v = verified[0] as { authenticationMethodId: string; authSession: string; authResponse: { response: { attestationObject: string } } };
  assert.equal(v.authenticationMethodId, "am-1");
  assert.equal(v.authSession, "sess-2");
  assert.equal(v.authResponse.response.attestationObject, "Bw");
});

test("add: no credential store is 'not supported'; a closed prompt is 'cancelled' and confirms nothing", async () => {
  assert.deepEqual(await addPasskey(noClient, undefined), { ok: false, problem: "not-supported" });
  let verifies = 0;
  const client: PasskeyClient = { ...noClient, enrollmentChallenge: async () => enrolChallenge as never, enrollmentVerify: async () => { verifies++; return {} as never; } };
  const result = await addPasskey(client, { get: async () => null, create: async () => { throw domError("NotAllowedError", "not allowed"); } });
  assert.deepEqual(result, { ok: false, problem: "cancelled" });
  assert.equal(verifies, 0);
});

/* ------------------------------- ask only once ------------------------------- */

test("the offer is made once per device, skipping it counts, and a broken store never blocks sign-in", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(alreadyOffered(store), false);
  markOffered(store);
  assert.equal(data.get(OFFER_KEY), "1");
  assert.equal(alreadyOffered(store), true);
  const broken = { getItem: () => { throw new Error("private mode"); }, setItem: () => { throw new Error("private mode"); } };
  assert.equal(alreadyOffered(broken), false);
  assert.doesNotThrow(() => markOffered(broken));
  assert.equal(alreadyOffered(undefined), false);
});
