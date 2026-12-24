/* ---------------------------------------------------------------------------
   A PER-USER, IN-PROCESS QUEUE for the account-security removals. It lived in the
   account Service and the sign-in-methods Service imported it from there, so one
   Service reached into another for a utility; it is its own module now.
--------------------------------------------------------------------------- */

/**
 * ONE ACCOUNT-SECURITY REMOVAL PER USER AT A TIME. Each reads Auth0's list, checks it and
 * deletes, and a second request in between would pass the same check: two removals of the
 * last two second steps would each see "two" and strip both. Auth0 cannot join a database
 * transaction, so the whole read, check and delete waits its turn, and the next one reads
 * the list the first one left. Shared by second steps and sign-in methods, so removing one
 * of each at once is ordered too. Within one process; `detach` guards the Identity rows
 * across processes.
 */
const turns = new Map<string, Promise<unknown>>();
export function inTurn<T>(userId: string, run: () => Promise<T>): Promise<T> {
  const next = (turns.get(userId) ?? Promise.resolve()).then(run, run);
  const settled = next.catch(() => undefined);
  turns.set(userId, settled);
  void settled.then(() => { if (turns.get(userId) === settled) turns.delete(userId); });
  return next;
}
