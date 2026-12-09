"use client";
import { useEffect } from "react";
import { Callout } from "@/components/ui/section";

/* ---------------------------------------------------------------------------
   WHAT THE BANK'S CALLBACK SAID, SHOWN ONCE (#83; the callback is #82).

   THE CALLBACK REDIRECTS TO `/settings?bank=connected|refused&message=…` because a
   redirect cannot carry state any other way, and the sentence is the Service's
   (`completeBankConsent`). It is shown once: the parameters are stripped from the
   address after the first paint, so a reload, a bookmark or a link pasted to
   someone does not replay "connected".

   THE MESSAGE IS TEXT FROM A URL, which anyone can write. It is capped by the page
   (`resultMessage`), drawn as text and never as markup, and carries no link or
   action, so the worst a crafted one can do is show a sentence in a callout.
--------------------------------------------------------------------------- */

const PARAMS = ["bank", "message", "source"] as const;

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
