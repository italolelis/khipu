"use client";
import { useEffect } from "react";
import { Callout } from "@/components/ui/section";

/* ---------------------------------------------------------------------------
   WHAT THE BANK'S CALLBACK SAID, SHOWN ONCE (#83; the callback is #82).

   THE CALLBACK REDIRECTS TO `/sources/connections?bank=connected|refused&reason=<code>` because a
   redirect cannot carry state any other way. The reason is a code from a closed set
   (`lib/aggregators/consent-reason.ts`), and the page maps it to a fixed sentence
   (`resultNotice`). It is shown once: the parameters are stripped from the
   address after the first paint, so a reload, a bookmark or a link pasted to
   someone does not replay "connected".

   NO TEXT FROM THE URL IS EVER DRAWN, because anyone can write a URL. A `message`
   parameter used to carry a sentence and Settings showed it, so a crafted link put
   arbitrary words inside Khipu. Now the URL picks among the fixed sentences, and an
   unknown code gets a generic one.
--------------------------------------------------------------------------- */

const PARAMS = ["bank", "reason", "message", "source"] as const;

export function BankResultNotice({ outcome, message }: { outcome: "connected" | "refused"; message: string | null }) {
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (!PARAMS.some((p) => url.searchParams.has(p))) return;
      PARAMS.forEach((p) => url.searchParams.delete(p));
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    } catch { /* an address that cannot be rewritten leaves the notice up, which is harmless */ }
  }, []);

  if (!message) return null;
  return (
    <div role="status">
      <Callout variant={outcome === "connected" ? "pos" : "danger"}>{message}</Callout>
    </div>
  );
}
