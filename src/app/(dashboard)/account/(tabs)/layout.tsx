import type { ReactNode } from "react";
import { hiddenAccountTabs } from "@/components/account/security-applies";
import { SectionTabs } from "@/components/chrome/section-tabs";
import { signInProvider } from "@/lib/auth/current";

/* ---------------------------------------------------------------------------
   Account's tabs, drawn once for its three readings (ADR-0030, khipu-private#413).

   THE PAGE'S OWN HEADER SAID IT: "when a fourth section arrives the page splits
   into readings rather than growing" (`docs/research/account-page-proposal.md` § Phase 2).
   It was three sections in one scroll (Profile, Sign-in & security, Access tokens)
   and the tokens card had its own read, so a reader who came to change a name paid
   for the token list. Now each is a route that reads what it draws.

   STILL ONE DOOR, THE AVATAR MENU, and no rail row: the strip is the section's
   own navigation and the rail lists sections only, so the argument that moved Account out of the rail holds.
--------------------------------------------------------------------------- */

export default function AccountTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="account" hide={hiddenAccountTabs(signInProvider())} />
      {children}
    </>
  );
}
