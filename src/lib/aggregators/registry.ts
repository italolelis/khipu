import type { StoredApplication } from "@/domain/aggregator";
import { decrypt, encrypt } from "@/lib/crypto";
import { enableBankingAggregator } from "./enablebanking/aggregator";
import type { Transport } from "./enablebanking/client";
import { publicKeyOf, rs256Signer } from "./enablebanking/signing";
import { AggregatorError, type Aggregator } from "./types";

/* ---------------------------------------------------------------------------
   WHICH AGGREGATOR A READER'S CALLS GO THROUGH, built from their own stored
   application (ADR-0016: each user brings their own).

   ONE ENTRY POINT, `aggregatorFor(application)`. The Service reads the
   application through `scope.store.aggregator.application()` and hands it in;
   this file opens the sealed key, builds the signer, and returns the port.
   Nothing here reads the store, so it cannot reach another reader's row.

   THE KEY IS OPENED HERE AND NOWHERE ELSE (to sign, and to derive the public half). It is sealed with the app-wide
   credential key (`lib/crypto.ts`) as the bare PEM, by `sealApplicationKey`,
   which is the only writer of that envelope's shape. It lives as a plain string
   only inside the signer.

   A TEST HANDS IN ITS OWN AGGREGATOR with `useAggregator`, the way the Sources
   tests push a stub adapter into `ADAPTERS` (spec #73 § Seam 1). The readiness
   checks run BEFORE the factory, so a Service test with the fake meets the same
   "no application id yet" refusal a reader would; only opening the key and
   choosing the vendor are replaced.
--------------------------------------------------------------------------- */

/** Builds the port from an application that has passed the readiness checks. */
export type AggregatorFactory = (app: StoredApplication & { appId: string; secret: string }) => Aggregator;

/** The envelope `StoredApplication.secret` holds: the PKCS#8 PEM, sealed. */
export const sealApplicationKey = (privateKeyPem: string): string => encrypt(privateKeyPem);

/** Enable Banking, from a stored application. `transport` is for tests; production uses `fetch`. */
export function openEnableBanking(
  app: StoredApplication,
  opts: { transport?: Transport } = {},
): Aggregator {
  const { appId, secret } = ready(app);
  if (app.keyAlgorithm && app.keyAlgorithm !== "RS256") {
    throw new AggregatorError(
      "application",
      `The bank connections key is ${app.keyAlgorithm}, which this version cannot sign with. Generate a new key.`,
    );
  }
  let pem: string;
  try {
    pem = decrypt(secret);
  } catch (e) {
    throw new AggregatorError(
      "application",
      "The bank connections key could not be opened. It may have been saved under another encryption key; generate a new one.",
      { cause: e },
    );
  }
  let signer;
  try {
    signer = rs256Signer(pem);
  } catch (e) {
    throw new AggregatorError("application", `The bank connections key cannot sign: ${(e as Error).message}`, { cause: e });
  }
  return enableBankingAggregator({ applicationId: appId, signer, transport: opts.transport });
}

/**
 * The PUBLIC half of the stored key, for the reader to upload. Derived from the private
 * key each time (the store keeps no copy of it), so this is the second and last place the
 * envelope is opened, and what leaves is the half that cannot sign.
 */
export function applicationPublicKey(app: StoredApplication | undefined): string {
  if (!app?.secret) throw new AggregatorError("application", "The bank connections application has no key yet. Generate one in Settings.");
  let pem: string;
  try {
    pem = decrypt(app.secret);
  } catch (e) {
    throw new AggregatorError(
      "application",
      "The bank connections key could not be opened. It may have been saved under another encryption key; generate a new one.",
      { cause: e },
    );
  }
  try {
    return publicKeyOf(pem);
  } catch (e) {
    throw new AggregatorError("application", `The bank connections key is not a usable key: ${(e as Error).message}`, { cause: e });
  }
}

function ready(app: StoredApplication | undefined): StoredApplication & { appId: string; secret: string } {
  if (!app) throw new AggregatorError("application", "There is no bank connections application yet. Set one up in Settings.");
  if (!app.secret) throw new AggregatorError("application", "The bank connections application has no key yet. Generate one in Settings.");
  if (!app.appId) {
    throw new AggregatorError("application", "The bank connections application has no application id yet. Paste it in Settings.");
  }
  return app as StoredApplication & { appId: string; secret: string };
}

const DEFAULT: AggregatorFactory = (app) => openEnableBanking(app);
let factory: AggregatorFactory = DEFAULT;

/** The reader's Aggregator, or an `application` refusal naming what is missing. Makes no call. */
export function aggregatorFor(app: StoredApplication | undefined): Aggregator {
  return factory(ready(app));
}

/** Replace the Aggregator for a test. Returns the function that puts the real one back. */
export function useAggregator(f: AggregatorFactory): () => void {
  factory = f;
  return () => { factory = DEFAULT; };
}
