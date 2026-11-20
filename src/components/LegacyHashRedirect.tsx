"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { navItem } from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   Old `#section` links still work.

   The sections were tabs behind a hash for months, so `/#subscriptions` is in
   bookmarks, in browser history and in the notes of anyone who used the app.
   Silently landing them on the overview would look like the section had been
   removed. One effect, on the overview only, that forwards the handful of hashes
   that used to mean something.

   `replace`, not `push`, so the back button does not bounce between the old URL
   and the new one.
--------------------------------------------------------------------------- */

export function LegacyHashRedirect() {
  const router = useRouter();
  useEffect(() => {
    const key = window.location.hash.slice(1);
    if (!key) return;
    const target = navItem(key);
    if (target && target.href !== "/") router.replace(target.href);
  }, [router]);
  return null;
}
