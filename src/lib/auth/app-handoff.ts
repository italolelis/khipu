/* ---------------------------------------------------------------------------
   THE NATIVE APP'S SIGN-IN, ON THE WIRE (ADR-0045 § The handoff): what the two
   `/oauth` routes accept, read from a request and judged, with no store and no session.

   OAuth 2.0's authorization code (RFC 6749) with PKCE, S256 only (RFC 7636), for a
   native app (RFC 8252). One client, no secret, one redirect.

   WHERE A REFUSAL GOES IS A SECURITY RULE (RFC 6749 § 4.1.2.1). A request with the
   wrong client or redirect is answered on a page and NEVER redirected, or the route
   would send a browser wherever a link told it to. Once both are right, every other
   fault goes back to the app as an `error`, since the app is who can act on it.
--------------------------------------------------------------------------- */

/** The one client: public, so there is no secret, and no registration. */
export const APP_CLIENT_ID = "khipu-app";

/**
 * The one redirect: the app's private-use scheme (RFC 8252 § 7.1), the same for every install.
 * It was a universal link on khipu.money until #207: iOS honours one only after Apple's servers
 * read a file from that domain, which no Khipu on a home network can offer them. ANOTHER APP
 * COULD CLAIM THE SCHEME, which is why authorizing asks the reader first.
 */
export const APP_REDIRECT_URI = "money.khipu.app:/callback";

/** The path that must reach its route with no session; `proxy.ts` matches it whole. */
export const APP_TOKEN_PATH = "/oauth/token";
const AUTHORIZE_PATH = "/oauth/authorize";

/* Set on the way back from signing in again, so that is asked once: a provider that sends
   no `auth_time` never gives proof, and would send the reader round for ever. A request
   that sets it itself only turns its own prompt into a refusal. */
const REAUTH_PARAM = "reauth";

// The base64url of a SHA-256 is exactly 43 characters.
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
// RFC 7636 § 4.1.
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

/* `state` rides in `returnTo`, which the OIDC login seals into a cookie; browsers drop one
   over 4096 bytes, and the sign-in would then fail at the callback with nothing said. */
const STATE_MAX = 512;

/** What Signed-in devices shows. A longer name is cut and never refused: the phone chose it. */
export const DEVICE_NAME_MAX = 80;

/**
 * A device's name as it is kept: trimmed, at most 80 characters, and without the control
 * and text-direction characters that could make one device's row read as another's.
 */
export function cleanDeviceName(raw: string): string {
  const plain = raw.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, "").trim();
  /* By code point: cutting a UTF-16 pair in half stores a character nothing can print. */
  return [...plain].slice(0, DEVICE_NAME_MAX).join("").trim();
}

export type OAuthError = { error: string; description: string };
const fault = (error: string, description: string): OAuthError => ({ error, description });

export type AuthorizeRequest = {
  codeChallenge: string;
  deviceName: string;
  state: string | null;
  /** The reader has already been sent to sign in again for this request. */
  reauthenticated: boolean;
};

export type ParsedAuthorize =
  | { kind: "ok"; request: AuthorizeRequest }
  /** Never redirected: the client or the redirect is not ours. */
  | { kind: "page" }
  | { kind: "redirect"; to: string };

/** The app's callback, with the outcome and the app's own `state`. */
export function appCallback(outcome: Record<string, string>, state: string | null): string {
  const url = new URL(APP_REDIRECT_URI);
  for (const [name, value] of Object.entries(outcome)) url.searchParams.set(name, value);
  if (state !== null) url.searchParams.set("state", state);
  return url.href;
}

export const appError = (e: OAuthError, state: string | null): string =>
  appCallback({ error: e.error, error_description: e.description }, state);

/** A parameter's one value; null when absent, empty or repeated (RFC 6749 § 3.1). */
function one(params: URLSearchParams, name: string): string | null {
  const all = params.getAll(name);
  return all.length === 1 && all[0] !== "" ? all[0]! : null;
}

export function parseAuthorize(params: URLSearchParams): ParsedAuthorize {
  if (one(params, "client_id") !== APP_CLIENT_ID || one(params, "redirect_uri") !== APP_REDIRECT_URI) {
    return { kind: "page" };
  }
  const state = one(params, "state");
  const refuse = (e: OAuthError, echoed = state): ParsedAuthorize => ({ kind: "redirect", to: appError(e, echoed) });

  if (params.has("state") && (state === null || encodeURIComponent(state).length > STATE_MAX)) {
    return refuse(fault("invalid_request", `state must be sent once, with at most ${STATE_MAX} characters once encoded.`), null);
  }
  const responseType = one(params, "response_type");
  if (responseType === null) return refuse(fault("invalid_request", "response_type is required, once."));
  if (responseType !== "code") return refuse(fault("unsupported_response_type", "Only response_type=code is supported."));
  /* An absent method means `plain` (RFC 7636 § 4.3), which is refused with the rest. */
  if (one(params, "code_challenge_method") !== "S256") {
    return refuse(fault("invalid_request", "code_challenge_method must be S256."));
  }
  const codeChallenge = one(params, "code_challenge");
  if (codeChallenge === null || !CHALLENGE.test(codeChallenge)) {
    return refuse(fault("invalid_request", "code_challenge must be the base64url SHA-256 of the verifier."));
  }
  const deviceName = cleanDeviceName(one(params, "device_name") ?? "");
  if (!deviceName) return refuse(fault("invalid_request", "device_name is required, once."));

  return {
    kind: "ok",
    request: {
      codeChallenge, state, deviceName,
      reauthenticated: params.has(REAUTH_PARAM),
    },
  };
}

/** This request again, for the confirmation's button: rebuilt, so nothing unread rides along. */
export const authorizePath = (request: AuthorizeRequest): string => `${AUTHORIZE_PATH}?${paramsOf(request)}`;

/** The same for after the reader has signed in again, marked so that is asked once. */
export function authorizeAgainPath(request: AuthorizeRequest): string {
  const params = paramsOf(request);
  params.set(REAUTH_PARAM, "done");
  return `${AUTHORIZE_PATH}?${params}`;
}

function paramsOf(request: AuthorizeRequest): URLSearchParams {
  const params = new URLSearchParams({
    response_type: "code", client_id: APP_CLIENT_ID, redirect_uri: APP_REDIRECT_URI,
    code_challenge: request.codeChallenge, code_challenge_method: "S256", device_name: request.deviceName,
  });
  if (request.state !== null) params.set("state", request.state);
  return params;
}

export type TokenRequest =
  | { grant: "authorization_code"; code: string; verifier: string }
  | { grant: "refresh_token"; refreshToken: string };

/** The token request, or the error RFC 6749 § 5.2 names for what is wrong with it. */
export function parseTokenRequest(params: URLSearchParams): TokenRequest | OAuthError {
  if (one(params, "client_id") !== APP_CLIENT_ID) return fault("invalid_client", `client_id must be ${APP_CLIENT_ID}.`);
  const grant = one(params, "grant_type");
  if (grant === null) return fault("invalid_request", "grant_type is required, once.");
  if (grant === "refresh_token") {
    const refreshToken = one(params, "refresh_token");
    return refreshToken === null
      ? fault("invalid_request", "refresh_token is required, once.") : { grant, refreshToken };
  }
  if (grant !== "authorization_code") {
    return fault("unsupported_grant_type", "Only authorization_code and refresh_token are supported.");
  }
  const code = one(params, "code");
  const verifier = one(params, "code_verifier");
  const redirect = one(params, "redirect_uri");
  if (code === null || verifier === null || redirect === null) {
    return fault("invalid_request", "code, code_verifier and redirect_uri are required, once each.");
  }
  if (!VERIFIER.test(verifier)) return fault("invalid_request", "code_verifier is not a PKCE verifier.");
  /* It must be the one the code was issued for (§ 4.1.3), and there is only one. */
  if (redirect !== APP_REDIRECT_URI) return INVALID_GRANT;
  return { grant, code, verifier };
}

/** Every dead code and refresh token, word for word: why is the owner's to see, not a caller's. */
export const INVALID_GRANT = fault("invalid_grant", "This sign-in is no longer valid. Sign in again.");
