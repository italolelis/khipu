/* ---------------------------------------------------------------------------
   ONE PROPERTY, ONE READING: the server half every tab's page shares (ADR-0030).

   Each of the five readings is its own route beneath the record, and each page is
   a few lines that say WHICH reading it is. The read, the 404 and the view are
   here once, so a sixth reading is a directory and a line in `PROPERTY_VIEWS`, not
   a copy of this. The reading is handed to the Service so the tab computes only
   what it shows.
--------------------------------------------------------------------------- */

import { notFound } from "next/navigation";
import { PropertyDetail } from "@/views/PropertyDetail";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { getPropertyPage } from "@/services/property";
import { OperationNotFound, sessionContext } from "@/services/operation";

export async function PropertyReading({ id, reading }: { id: string; reading: string }) {
  const ctx = sessionContext(await currentScope());

  /* FOUND WITHIN THE READER'S OWN PROPERTIES, so somebody else's id is a 404
     rather than a forbidden — the same reasoning as the write path, where
     touching a property that is not yours is indistinguishable from touching one
     that does not exist. A non-numeric id lands here too.

     KNOWN: THE READER SEES THE 404 PAGE, BUT THE STATUS IS 200. Measured, not
     assumed — /nosuchpage returns a real 404 while /property/9999 returns 200
     with the not-found body. The route group has a `loading.tsx`, which makes a
     Suspense boundary, so Next flushes the shell before this component runs and
     the status is already committed by the time `notFound()` is called. Removing
     the shared loading state to fix a status code nothing in a single-user
     self-hosted app reads would be the wrong trade. Recorded so the next person
     knows it was understood rather than missed. */
  let page, currencies;
  try {
    [page, currencies] = await Promise.all([
      getPropertyPage(ctx, { id: Number(id), reading }), getCurrencyOptions(ctx, undefined),
    ]);
  } catch (e) {
    if (e instanceof OperationNotFound) notFound();
    throw e;
  }
  const { property } = page;

  return (
    <PropertyDetail
      property={property}
      reading={reading}
      options={page.options}
      currencies={currencies}
      /* Priced against THIS purchase and THIS region, so the suggestions are
         about the property in front of the reader rather than the country in
         general. Built on the server: the packs are not client data. */
      costOptions={page.costOptions}
      /* THE PROPOSALS, read in parallel by the Service (see `getPropertyPage`):
         on every render, not behind a button, because detection is substring
         matching against a handful of pack patterns and writes nothing. */
      proposals={page.proposals}
      dismissedProposals={page.dismissed}
      seriesProposals={page.series}
      /* With no key the Assist degrades to one muted sentence pointing at
         Settings, never a dead button. */
      aiConnected={page.aiConnected}
      /* COMPUTED WHERE THE CLOCK IS READ, once, from the reader's residence
         pack: a date, or the reason there is none. */
      holding={page.holding}
      taxRow={page.taxRow}
      unlinked={page.unlinked}
      conflicts={property.conflicts}
    />
  );
}
