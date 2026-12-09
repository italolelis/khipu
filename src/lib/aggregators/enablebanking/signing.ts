import { createPrivateKey, createPublicKey, generateKeyPair, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { promisify } from "node:util";

/* ---------------------------------------------------------------------------
   THE APPLICATION'S SIGNATURE, BEHIND ONE INTERFACE.

   Enable Banking authenticates an application, not a person: every call carries
   a JWT signed with the application's private key, and "with one authorisation
   token you are able to access all account information sessions" (vendor FAQ).
   So this key is a master credential, and the shape of this file follows from
   two facts about it.

   ONLY RS256 IS ACCEPTED TODAY ("alg: RS256 (always the same, only RS256 is
   supported)", API reference § JWT format and signature). The key is RSA-3072:
   NSA's CNSA 2.0 FAQ names 3072 as the interim floor and NIST IR 8547 retires
   every RSA size after 2030, so 4096 buys nothing (ADR-0016 § Post-quantum
   posture). A smaller key is refused here rather than trusted.

   THE ALGORITHM IS AN INTERFACE, NOT A CONSTANT, so ML-DSA is a second
   implementation of `ApplicationSigner` and a stored value on the Connection the
   day the vendor accepts it, not a hunt through the client for "RS256". The
   signer reports its own `algorithm` and `keyType`, and the Connection records
   them, so a stored key always says what it is.

   THE KEY IS MADE ON THE SERVER (ADR-0016, amended 2026-12-09): the private half
   is encrypted into the application Connection and never reaches a browser.
   `generateApplicationKey` is that step; the reader downloads only the public
   half, which the vendor's registration accepts as "certificate or public key"
   (API reference § Application registration API).
--------------------------------------------------------------------------- */

/** What signs the application token. One implementation today; ML-DSA is the next. */
export interface ApplicationSigner {
  /** The JWT `alg` this signer produces. */
  readonly algorithm: "RS256";
  /** Recorded on the Connection beside the key, so the stored key says what it is. */
  readonly keyType: string;
  sign(input: Buffer): Buffer;
}

/** The floor for an RSA application key. ADR-0016 § Post-quantum posture. */
export const MIN_RSA_BITS = 3072;

/** The vendor's maximum token lifetime: "Tokens created with longer TTL are not accepted". */
export const MAX_TOKEN_TTL_SECONDS = 86_400;

/**
 * An hour by default. The vendor allows a day; a token that leaks from a log is
 * worth less the sooner it ends, and minting one costs a few milliseconds.
 */
export const DEFAULT_TOKEN_TTL_SECONDS = 3_600;

export function rs256Signer(privateKeyPem: string): ApplicationSigner {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "rsa") {
    throw new Error(`The application key must be RSA for RS256; this one is ${key.asymmetricKeyType ?? "unknown"}.`);
  }
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < MIN_RSA_BITS) {
    throw new Error(`The application key is RSA-${bits}; at least RSA-${MIN_RSA_BITS} is required.`);
  }
  return {
    algorithm: "RS256",
    keyType: `RSA-${bits}`,
    sign: (input) => nodeSign("sha256", input, key),
  };
}

/** A fresh RSA-3072 pair. The private half is the secret; the public half is what the reader uploads. */
export function generateApplicationKey(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: MIN_RSA_BITS,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { privateKeyPem: privateKey, publicKeyPem: publicKey };
}

const generateKeyPairAsync = promisify(generateKeyPair);

/**
 * The same pair, made off the event loop. RSA-3072 takes long enough that the
 * synchronous form stalls every other request while it runs; the Service uses this
 * one, and the sync form stays for scripts and tests that want a pair at import time.
 */
export async function generateApplicationKeyAsync(): Promise<{ privateKeyPem: string; publicKeyPem: string }> {
  const { privateKey, publicKey } = await generateKeyPairAsync("rsa", {
    modulusLength: MIN_RSA_BITS,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { privateKeyPem: privateKey, publicKeyPem: publicKey };
}

/** The public half of a private key, as the PEM the vendor's registration accepts. */
export function publicKeyOf(privateKeyPem: string): string {
  return createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "pem" }) as string;
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** The bearer token for one request (or a few), per the vendor's JWT contract. */
export function applicationToken(
  signer: ApplicationSigner,
  applicationId: string,
  opts: { now?: () => number; ttlSeconds?: number } = {},
): string {
  const ttl = opts.ttlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS;
  if (!(ttl > 0)) throw new Error("A token lifetime must be positive.");
  if (ttl > MAX_TOKEN_TTL_SECONDS) {
    throw new Error(`A token may live at most 24 hours (${MAX_TOKEN_TTL_SECONDS} s); the vendor rejects longer.`);
  }
  const iat = Math.floor((opts.now ?? Date.now)() / 1000);
  const header = b64url({ typ: "JWT", alg: signer.algorithm, kid: applicationId });
  const body = b64url({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp: iat + ttl });
  const signature = signer.sign(Buffer.from(`${header}.${body}`, "utf8")).toString("base64url");
  return `${header}.${body}.${signature}`;
}
