/* ---------------------------------------------------------------------------
   Calling a server action that might outlive the connection.

   A FULL SYNC TOOK 2.2 MINUTES AND FINISHED — the server logged
   `POST /settings 200 in 2.2min`. The browser had already given up on the
   request, so the `await` rejected with `TypeError: Failed to fetch`, nothing
   caught it, and the reader got a red runtime-error overlay pointing at the
   component that happened to be rendering. Two things wrong with that: the
   sync had actually worked, and the message said the opposite.

   THE DISTINCTION THAT MATTERS is between "the action failed" and "we stopped
   listening". The first is a real error and should say so. The second means
   the work is still running on the server and its result is already being
   written to the database — connections record `lastSyncedAt`, imports get a
   row — so the honest instruction is to look again in a moment, not to retry.
   Retrying is the one thing that could actually cause harm here, by starting a
   second long pull on top of the first.

   `Failed to fetch` is what every browser throws when a request never
   completes: connection dropped, tab throttled, laptop slept, server
   restarted. None of those tell us the action failed, and it is not safe to
   assume it did.
--------------------------------------------------------------------------- */

export type ActionOutcome<T> =
  | { kind: "done"; value: T }
  /** The request never completed. The action may well have. */
  | { kind: "disconnected"; message: string }
  | { kind: "failed"; message: string };

/** True for the network-level rejections a server action can produce. */
function lostConnection(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e instanceof TypeError
    || /failed to fetch|network|load failed|connection/i.test(e.message);
}

export async function callAction<T>(fn: () => Promise<T>): Promise<ActionOutcome<T>> {
  try {
    return { kind: "done", value: await fn() };
  } catch (e) {
    if (lostConnection(e)) {
      return {
        kind: "disconnected",
        message:
          "Still running. The connection dropped before it finished, but the work carries on " +
          "on this machine — reload in a moment to see the result. Do not start another.",
      };
    }
    // A real failure, and worth showing verbatim: these are our own messages.
    return { kind: "failed", message: e instanceof Error ? e.message : "Something went wrong." };
  }
}
