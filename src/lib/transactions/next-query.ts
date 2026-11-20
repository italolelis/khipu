/* ---------------------------------------------------------------------------
   THE URL EVERY CONTROL ON THE TRANSACTIONS TABLE NAVIGATES TO (khipu-private#420).

   BUILT FROM THE ADDRESS BAR'S OWN QUERY, patched, never from the few filters
   the table happens to render controls for. The Overview links here with a
   Bucket, a date window and a direction, none of which has a control; a rebuild
   from the visible controls dropped them on the first page turn and showed a
   different set from the figure that was clicked. Only what a control changes is
   touched; everything else, known or not, travels.
--------------------------------------------------------------------------- */

export function nextQuery(current: URLSearchParams, patch: Record<string, string | undefined>): URLSearchParams {
  const next = new URLSearchParams(current.toString());
  for (const [k, v] of Object.entries(patch)) {
    if (v) next.set(k, v); else next.delete(k);
  }
  // Any change to the FILTER goes back to the first page. Narrowing 10,000
  // matches to 12 while sitting on page 40 would land on a page that no
  // longer exists — clamped server-side, but silently confusing.
  if (!("page" in patch)) next.delete("page");
  return next;
}
