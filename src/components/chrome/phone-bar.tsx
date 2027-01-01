"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SOURCES, sourcesStatus, type RailCounts } from "@/lib/navigation";
import { AccountMenu } from "@/components/chrome/account-menu";
import { PaletteTrigger } from "@/components/chrome/command-palette";
import { JobStatus } from "@/components/chrome/job-status";
import { TONE_TEXT } from "@/components/ui/tone";
import { Wordmark } from "@/components/ui/wordmark";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The phone's header: the name of the app, and what the rail holds on a wide screen
   that the bottom bar does not.

   A PHONE ONLY. Above `sm` there is no bar at all (ADR-0048): the rail has all of
   this, and `display: none` takes this copy out of the accessibility tree with it.

   IT SCROLLS AWAY. The bar it replaces was pinned, and on a 390px screen a pinned bar
   above and a pinned bar below left the page a letterbox. The bottom bar is the one a
   thumb needs, so the bottom bar is the one that stays.

   SOURCES, AS A STATUS (#110, ADR-0038). A wide screen has Sources as a row with its
   count; the bottom bar lists the places that show money. So the one row about the
   DATA is this: "Data current", or how many are stale, a tap from anywhere. It READS
   `counts.stale`, the figure the rail's count and the Sources page also read, through
   `sourcesStatus`, which also refuses to say "current" about a count the frame did not
   load.
--------------------------------------------------------------------------- */

export function PhoneBar({ counts = { review: 0 }, owner, signedIn = false }: {
  counts?: RailCounts;
  owner?: string;
  signedIn?: boolean;
}) {
  const pathname = usePathname();
  const status = sourcesStatus(counts);
  return (
    <header data-slot="phone-bar" className="flex items-center gap-1 px-4 pt-4 pb-2 sm:hidden">
      <Link href="/" aria-label="Khipu" className="mr-auto flex min-h-11 items-center rounded-md text-xl">
        <Wordmark />
      </Link>
      <JobStatus placement="bar" />
      <Link
        href={SOURCES.href} prefetch={false} data-slot="sources-status"
        aria-current={pathname.startsWith(SOURCES.href) ? "page" : undefined}
        aria-label={status.text === SOURCES.label ? SOURCES.label : `${SOURCES.label}: ${status.text}`}
        className={cn(
          "flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-sm hover:bg-accent",
          TONE_TEXT[status.tone],
        )}
      >
        {status.text}
      </Link>
      <PaletteTrigger placement="bar" />
      <AccountMenu placement="bar" owner={owner} signedIn={signedIn} />
    </header>
  );
}
