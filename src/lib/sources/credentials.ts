import { decrypt, encrypt, fingerprint } from "@/lib/crypto";
import type { Scope } from "@/lib/scope";
import { isRetired } from "@/domain/connections";
import { SESSION_KEY, type Credentials, type SessionSink } from "./types";

/* ---------------------------------------------------------------------------
   Stored credentials, and the one rule that makes them storable at all.

   THE ENVELOPE IS OPENED AND SEALED HERE, ABOVE THE PORT, AND NEVER BEHIND IT.
   What is stored is AES-256-GCM — `iv.tag.ciphertext`, base64, dot-joined — under
   ONE app-wide key held in a 0600 keyfile beside the database, sealed by
   `@/lib/crypto`. Deliberately stated that way rather than as the per-user
   wrapped DEK `docs/self-hosting/encryption.md` designs, which is not what the code does: AGENTS.md
   is the honest version — "the key lives beside the database, so it defends
   against a stray copy, not against someone who already has the home
   directory".

   khipu-private#146 moved these functions onto `scope.store.connections`, which stores a
   string it cannot read. Two reasons the boundary is here and not one rung
   lower:

     - A port that took a `Credentials` object would have to encrypt in BOTH
       adapters, and two implementations of an envelope is how one of them ends
       up writing plaintext into a column nobody reads closely. There is one
       `encrypt` in this app and one `decrypt`.
     - It is what makes "still encrypted at rest" a CHECKABLE claim. The stored
       column is ciphertext by the time the adapter sees it, so a test can read
       the column back through the port and assert it does not contain the
       secret — which `store-parity.test.ts` does, on both adapters.

   EVERY FUNCTION HERE IS ASYNC SINCE khipu-private#146, and that is the port's shape rather
   than a property of the cipher: ADR-0004 requires the data layer to be
   async-only on both adapters, because "a half-async database layer means every
   caller has to know which half it is in, and the compiler cannot tell them".
   `encrypt` and `decrypt` themselves are still synchronous.
--------------------------------------------------------------------------- */

/** Read and decrypt stored credentials. Server-side only, never serialised out. */
export async function getCredentials(
  scope: Scope, sourceId: string,
): Promise<Credentials | null> {
  const row = await scope.store.connections.find(sourceId);
  if (!row?.secret) return null;   // genuinely not configured

  // A row EXISTS and its ciphertext will not open. That is not the same thing
  // as "not connected", and collapsing the two was inventory item 10: a
  // scoping or key-rotation bug then presents in the UI as an unconfigured
  // source, the user reconnects, and the real fault is never seen. Mark the
  // connection so the settings page can say what actually happened.
  try {
    return JSON.parse(decrypt(row.secret)) as Credentials;
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    /* `patch` AND NOT `save`, WHICH IS THE PORT DISTINCTION THAT MATTERS HERE.
       This is recording something that happened to a connection that plainly
       exists — we just read its row — and an upsert would be able to mint one.
       `src/domain/connections.ts` § patch argues why a row created by a status
       write is a connection nobody configured. */
    await scope.store.connections.patch(sourceId, {
      status: "error",
      statusDetail: `Stored credentials could not be decrypted: ${detail}`,
    });
    throw new CredentialsUnreadableError(
      `${sourceId}: stored credentials could not be decrypted. The encryption key has ` +
      `changed, or the row belongs to a different user. Reconnect the source to replace them.`,
    );
  }
}

/** The ciphertext exists but will not open. Never silently "not connected". */
export class CredentialsUnreadableError extends Error {}

/**
 * Is this source configured? Answered WITHOUT decrypting.
 *
 * For the "show the AI button" kind of question. getCredentials now throws on
 * unreadable ciphertext, which is right for code that is about to use the
 * secret and wrong for a page render — one corrupt key should not take the
 * dashboard down with it.
 *
 * IT READS THE ROW AND LOOKS AT THE COLUMN, which is what "without decrypting"
 * means: the ciphertext is in hand and is never passed to `decrypt`. A port
 * method answering the boolean instead would be tidier and would put the
 * question "is this configured" inside the adapter, where it would be answered
 * twice — and the two answers are exactly what `connections_user_source` being
 * unique on the PAIR rather than on the source id exists to keep apart.
 */
export async function hasCredentials(scope: Scope, sourceId: string): Promise<boolean> {
  const row = await scope.store.connections.find(sourceId);
  return !!row?.secret;
}

export async function saveCredentials(
  scope: Scope, sourceId: string, creds: Credentials, primaryKey = "apiKey",
): Promise<void> {
  /* THE CIPHERTEXT IS PRODUCED HERE, SO THE PORT NEVER SEES THE SECRET. The
     block at the top of this file argues why that boundary is at this line. */
  const secret = encrypt(JSON.stringify(creds));
  const fp = creds[primaryKey] ? fingerprint(creds[primaryKey]) : null;
  await scope.store.connections.save(sourceId, {
    secret, fingerprint: fp, status: "configured", statusDetail: null,
  });
}

/**
 * WHERE AN ADAPTER'S SESSION STATE GOES BACK: into THIS connection's sealed secret, beside the key it was
 * opened with (`SESSION_KEY`). The envelope is opened, one field set and the whole thing sealed again by
 * the same `encrypt` as every other credential, so what the database holds is still one AES-GCM string.
 *
 * IT WRITES ONLY IF THE CONNECTION IS STILL THE ONE THAT STARTED THE CALL. A sync reads the credentials,
 * talks to the bank for seconds, then saves; a reader who reconnects with a new key in between would
 * otherwise have the old key written back over it by the sync that was already running. The other fields
 * are compared, and a connection that changed or went away is left exactly as it now is: the state is
 * only a cache of a registration, and losing it costs one re-registration.
 */
export function sessionSink(scope: Scope, sourceId: string, started: Credentials): SessionSink {
  return {
    async save(state) {
      const row = await scope.store.connections.find(sourceId);
      if (!row?.secret) return;
      let now: Credentials;
      try { now = JSON.parse(decrypt(row.secret)) as Credentials; } catch { return; }
      const same = (a: Credentials, b: Credentials) => {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => k !== SESSION_KEY));
        return [...keys].every((k) => a[k] === b[k]);
      };
      if (!same(now, started)) return;
      await scope.store.connections.patch(sourceId, { secret: encrypt(JSON.stringify({ ...now, [SESSION_KEY]: state })) });
    },
  };
}

export async function deleteConnection(scope: Scope, sourceId: string): Promise<void> {
  await scope.store.connections.remove(sourceId);
}

export async function setStatus(
  scope: Scope, sourceId: string, status: string, detail?: string, tested = false,
): Promise<void> {
  /* `lastTestedAt` IS ONLY SET WHEN SOMETHING WAS ACTUALLY TESTED, which is
     what the `tested` flag is for: `undefined` is dropped by the port and
     `null` is kept, so omitting the field leaves the previous test's timestamp
     alone rather than clearing it. A status write that blanked it would make a
     source that has been verified look like one that never has. */
  await scope.store.connections.patch(sourceId, {
    status,
    statusDetail: detail ?? null,
    lastTestedAt: tested ? Math.floor(Date.now() / 1000) : undefined,
  });
}

export async function markSynced(scope: Scope, sourceId: string): Promise<void> {
  // Seconds, not milliseconds: every `*_at` integer in both schemas is seconds
  // and `src/lib/jobs.ts` compares columns like it against `Date.now() / 1000`.
  await scope.store.connections.patch(sourceId, {
    lastSyncedAt: Math.floor(Date.now() / 1000),
  });
}

/** Safe projection for the browser — never includes the secret. */
export async function listConnections(scope: Scope) {
  /* THE PROJECTION IS THE PORT'S, AND THE SECRET IS NOT IN ITS TYPE. That is
     stronger than this function omitting it: `ConnectionSummary` has no
     `secret` field at all, so a projection widened by hand is a compile error
     rather than an AES envelope in an RSC payload. AGENTS.md: credentials are
     "never returned to the browser — only a masked fingerprint". */
  /* A RETIRED API ROUTE IS NOT A CONNECTION THE READER MANAGES HERE (#86): it never fetches again and its
     Connection stays only as the marker of its span and the carrier of the revoke reminder, which the
     bank's row shows. Listed, it would offer a Sync, a test and a Disconnect, none of which it can do. */
  return (await scope.store.connections.list()).filter((c) => !isRetired(c));
}
