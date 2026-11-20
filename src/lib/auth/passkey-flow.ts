import { serializeCredential } from "@auth0/nextjs-auth0/client";
import type { PasskeyBrowserClient } from "@auth0/nextjs-auth0/types";
import { SIGN_IN_AGAIN } from "./recent-sign-in";

/* ---------------------------------------------------------------------------
   The passkey steps of /login and /signup, apart from the screen. khipu-private#309.

   THE SAME SHAPE AS ./passwordless-flow.ts: the SDK's client and the browser's
   credential store are passed IN, so every way a passkey can fail runs in a test
   with a stub and no browser. Nothing here reaches Auth0 by itself.

   THREE WAYS IN, AND WHY THE FIRST IS NOT THE SDK'S `passkey.login()`.
     1. Conditional (autofill) sign-in, `conditionalSignIn`: the browser offers a
        saved passkey from the email field. The SDK's `login()` cannot do it: it
        calls `navigator.credentials.get` with no `mediation`, which opens a modal
        and cannot sit quietly behind a text field. So this runs the same three
        steps the SDK does (its own `/auth/passkey/challenge` and `/get-token`
        routes, and its own `serializeCredential`) with `mediation: "conditional"`
        added. The session cookie is set by the SDK's route, exactly as for login().
     2. A button, `signInWithPasskey`, through the SDK's `passkey.login()`, for
        browsers without conditional UI.
     3. Enrolling a passkey for someone already signed in, `addPasskey`, through the
        SDK's enrolment calls (Auth0's My Account API).

   WHICH USER A PASSKEY IS. A passkey belongs to a user of Auth0's DATABASE
   connection, so signing in with one presents a subject like `auth0|…`. Someone
   who first arrived by an emailed code has an `email|…` subject: a different
   Identity, and it joins the same Khipu only by `resolveSignIn`'s rule, a verified
   address both carry (khipu-private#304). Nothing here decides that, and `sign-in.test.ts` pins it.
--------------------------------------------------------------------------- */

/** What went wrong, in the terms of what the reader should do next. */
export type PasskeyProblem =
  | "cancelled" | "not-supported" | "nothing-saved" | "unreachable" | "failed"
  /* Adding one was refused until the person signs in again (khipu-private#327, `proxy.ts`). */
  | "sign-in-again";

/** Plain words, and each says what to do. */
export const PASSKEY_MESSAGE: Record<PasskeyProblem, string> = {
  cancelled: "No problem, nothing was changed. You can try again, or use a code from your email instead.",
  "not-supported": "This browser or device cannot use passkeys. Use a code from your email instead.",
  "nothing-saved": "There is no passkey for Khipu saved on this device. Use a code from your email, then add a passkey afterwards.",
  unreachable: "We could not reach the sign-in service. Check your connection and try again.",
  failed: "That did not work. Try again, or use a code from your email instead.",
  "sign-in-again": SIGN_IN_AGAIN,
};

function wordsOf(err: unknown): string {
  if (typeof err !== "object" || err === null) return "";
  const e = err as Record<string, unknown>;
  return [e.name, e.error, e.error_description, e.code, e.message]
    .filter((v) => typeof v === "string").join(" ").toLowerCase();
}

/**
 * Sort a failure into the five things worth telling the reader.
 *
 * The browser reports "the person closed the prompt", "it timed out" and "nothing
 * matched" all as `NotAllowedError`, and the SDK wraps the message in its own error,
 * so the words are read as well as the name. The unsure case is "failed", never
 * "cancelled": telling someone they cancelled when something broke hides the fault.
 */
export function classifyPasskeyError(err: unknown): PasskeyProblem {
  const words = wordsOf(err);
  if (/reauth_required/.test(words)) return "sign-in-again";
  if (/webauthn_not_supported|not supported|notsupported/.test(words)) return "not-supported";
  if (/no passkey|no credentials|no_passkey|user_not_found|invalid_grant|unknown credential|not recognized/.test(words)) return "nothing-saved";
  if (/notallowed|not allowed|abort|cancel|timed out|timeout/.test(words)) return "cancelled";
  if (/client_error|network|failed to fetch|fetch failed/.test(words)) return "unreachable";
  return "failed";
}

export type PasskeyResult = { ok: true } | { ok: false; problem: PasskeyProblem };

async function attempt(run: () => Promise<void>): Promise<PasskeyResult> {
  try {
    await run();
    return { ok: true };
  } catch (err) {
    return { ok: false, problem: classifyPasskeyError(err) };
  }
}

/* ------------------------------ capability ------------------------------ */

/** The parts of `window` the detection reads; a test passes a plain object. */
export interface PasskeyWindow {
  PublicKeyCredential?: {
    isConditionalMediationAvailable?: () => Promise<boolean>;
  } | undefined;
}

/**
 * `conditional`: the browser can offer a saved passkey from a field.
 * `button`: it can use passkeys, but only from a button press.
 * `none`: no WebAuthn at all.
 */
export type PasskeyCapability = "conditional" | "button" | "none";

export async function detectCapability(win: PasskeyWindow | undefined): Promise<PasskeyCapability> {
  const pkc = win?.PublicKeyCredential;
  if (!pkc) return "none";
  try {
    if (typeof pkc.isConditionalMediationAvailable === "function" && (await pkc.isConditionalMediationAvailable())) {
      return "conditional";
    }
  } catch {
    /* A browser that throws here simply has no conditional UI. */
  }
  return "button";
}

/* ------------------------------- ceremonies ------------------------------ */

/** The browser's credential store. */
export type Credentials = Pick<CredentialsContainer, "get" | "create">;

/** The SDK's browser client, as far as these steps use it. */
export type PasskeyClient = Pick<PasskeyBrowserClient, "login" | "enrollmentChallenge" | "enrollmentVerify">;

/** The button path: the SDK fetches the challenge, asks the browser, and opens the session. */
export const signInWithPasskey = (client: PasskeyClient) => attempt(() => client.login());

function fromBase64Url(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

interface WireCredential { id: string; type: "public-key"; transports?: string[] }
const descriptors = (list: WireCredential[] | undefined) =>
  (list ?? []).map((c) => ({ ...c, id: fromBase64Url(c.id) })) as PublicKeyCredentialDescriptor[];

/** Auth0 sends binary fields as base64url strings; the browser wants buffers. */
export function decodeRequestOptions(raw: { challenge: string; allowCredentials?: WireCredential[] } & Record<string, unknown>): PublicKeyCredentialRequestOptions {
  return { ...raw, challenge: fromBase64Url(raw.challenge), allowCredentials: descriptors(raw.allowCredentials) } as PublicKeyCredentialRequestOptions;
}

export function decodeCreationOptions(
  raw: { challenge: string; user: { id: string } & Record<string, unknown>; excludeCredentials?: WireCredential[] } & Record<string, unknown>,
): PublicKeyCredentialCreationOptions {
  return { ...raw, challenge: fromBase64Url(raw.challenge), user: { ...raw.user, id: fromBase64Url(raw.user.id) }, excludeCredentials: descriptors(raw.excludeCredentials) } as unknown as PublicKeyCredentialCreationOptions;
}

export interface ConditionalDeps {
  credentials: Credentials;
  fetch: typeof fetch;
  /** Aborted when the reader leaves the page or presses the button, which ends the quiet wait. */
  signal?: AbortSignal;
}

/** Where the SDK mounts its passkey routes; the same defaults its own client uses. */
export const CHALLENGE_ROUTE = "/auth/passkey/challenge";
export const GET_TOKEN_ROUTE = "/auth/passkey/get-token";

async function post(f: typeof fetch, url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await f(url, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body) });
  if (!res.ok) return Promise.reject(await res.json().catch(() => ({ error: "client_error" })));
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

/**
 * Wait, quietly, for the reader to pick a saved passkey from the email field.
 * Resolves when they do and the session is open, or with the reason it did not.
 * A pending wait that is aborted is `cancelled` and the caller should say nothing.
 */
export function conditionalSignIn({ credentials, fetch: f, signal }: ConditionalDeps): Promise<PasskeyResult> {
  return attempt(async () => {
    const challenge = await post(f, CHALLENGE_ROUTE, {}) as { authSession: string; authnParamsPublicKey: Parameters<typeof decodeRequestOptions>[0] };
    const credential = await credentials.get({
      mediation: "conditional",
      ...(signal ? { signal } : {}),
      publicKey: decodeRequestOptions(challenge.authnParamsPublicKey),
    });
    if (!credential) throw new Error("no credentials were returned");
    await post(f, GET_TOKEN_ROUTE, { authSession: challenge.authSession, authResponse: serializeCredential(credential as PublicKeyCredential) });
  });
}

/** Save a passkey on this device for the person who is signed in now. */
export function addPasskey(client: PasskeyClient, credentials: Credentials | undefined): Promise<PasskeyResult> {
  return attempt(async () => {
    if (!credentials) throw Object.assign(new Error("not supported"), { name: "NotSupportedError" });
    const challenge = await client.enrollmentChallenge();
    const credential = await credentials.create({
      publicKey: decodeCreationOptions(challenge.authnParamsPublicKey as unknown as Parameters<typeof decodeCreationOptions>[0]),
    });
    if (!credential) throw new Error("no credentials were returned");
    await client.enrollmentVerify({
      authenticationMethodId: challenge.authenticationMethodId,
      authSession: challenge.authSession,
      authResponse: serializeCredential(credential as PublicKeyCredential),
    });
  });
}

/* ------------------------- "ask once" on this device ------------------------ */

export const OFFER_KEY = "khipu.passkey-offered";

/** The part of `localStorage` used. Private browsing can make it throw, and that must not break sign-in. */
export type OfferStore = Pick<Storage, "getItem" | "setItem">;

export function alreadyOffered(store: OfferStore | undefined): boolean {
  try { return store?.getItem(OFFER_KEY) === "1"; } catch { return false; }
}

/** Written when the offer is SHOWN, not when it is accepted: skipping it counts, so it is never nagged. */
export function markOffered(store: OfferStore | undefined): void {
  try { store?.setItem(OFFER_KEY, "1"); } catch { /* the offer then shows again next time, which is the lesser harm */ }
}
