"use client";
import { useCallback } from "react";
import { useRouter } from "next/navigation";

/* ---------------------------------------------------------------------------
   Pull the server's answer again after writing to it.

   `revalidatePath` IN A SERVER ACTION IS NOT ENOUGH, and this was found the
   obvious way: a reader added two subscriptions, the confirmation said "2 added,
   with 11 past charges attached", and the list above it still said "0 live". A
   manual reload showed both. Nothing was lost and nothing was wrong with the
   write — the screen was simply reporting a state that no longer existed.

   The reason is that `revalidatePath` marks the router cache STALE; it does not
   re-fetch anything. Next re-renders the server component tree on the next
   NAVIGATION, and the dashboard's sections are client-side tabs behind a hash,
   so no navigation ever happens. The props the view was rendered with are the
   props it keeps.

   `router.refresh()` is the missing half: it re-runs the server components and
   hands the client the new props, without losing local state — the open row, the
   scroll position and the flash message all survive, which is why this is
   preferable to `window.location.reload()`.

   IT WAS MISSING EVERYWHERE, not just in one view. `router.refresh` appeared
   nowhere in the codebase, so every write in the app had this shape: the action
   succeeded, the toast was honest, and the figures on screen were from before.
   That is the quiet kind of wrong this project cares most about — the number is
   not wrong, it is just no longer true, and nothing on screen says so.

   Hence a hook rather than a call: one place to explain it, and a name that says
   what the caller wants rather than which Next API does it.
--------------------------------------------------------------------------- */

/**
 * Returns a function that re-reads the page's server data.
 *
 * Call it after any action that wrote something the current screen displays.
 * Cheap: this app reads SQLite on the same machine.
 */
export function useRefresh(): () => void {
  const router = useRouter();
  return useCallback(() => router.refresh(), [router]);
}
