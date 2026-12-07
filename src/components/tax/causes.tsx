"use client";

/* ---------------------------------------------------------------------------
   WHY A LINE HAS NO FIGURE, AS A SHORT LIST (`lib/tax/causes.ts`). One entry per
   thing to do: seventeen securities with no type are one entry naming them and
   one action, never seventeen clauses. Generic: it renders whatever causes a
   pack wrote, and knows no country.

   ONE PRIMARY ACTION. The first entry with a fix gets the button; the others
   keep theirs as a quiet link, so the drawer never offers three equal buttons
   for three different jobs.

   WHAT AN ACTION DOES is the caller's when it stays on the page (`onFix`: open
   the editor for a need, focus the reader's own figure); a link goes where the
   fact lives; a plain instruction is said and not pretended to be a button.
--------------------------------------------------------------------------- */

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { causeGroups, groupSentence, type CauseGroup } from "@/lib/tax/causes";
import type { CauseFix, WithheldCause } from "@/lib/tax/types";

/** How many subjects a collapsed entry names before it counts the rest. */
const NAMED = 4;

/* A fix can be a long sentence: it wraps inside the drawer rather than pushing past it. */
const WRAP = "h-auto max-w-full self-start py-1.5 text-left whitespace-normal";

function subjectsOf(g: CauseGroup): string | null {
  if (g.count < 2) return null;
  const shown = g.subjects.slice(0, NAMED).join(", ");
  const rest = g.subjects.length - NAMED;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

function FixAction({ fix, primary, onFix }: { fix: CauseFix; primary: boolean; onFix?: (fix: CauseFix) => void }) {
  if (fix.kind === "text") return <p className="text-[12.5px] text-muted-foreground">{fix.label}.</p>;
  if (fix.kind === "link") {
    return primary
      ? <Button size="sm" variant="outline" className={WRAP} asChild><Link href={fix.href}>{fix.label}</Link></Button>
      : <Link href={fix.href} className="self-start text-[12.5px] underline underline-offset-2">{fix.label}</Link>;
  }
  if (!onFix) return <p className="text-[12.5px] text-muted-foreground">{fix.label}.</p>;
  return primary
    ? <Button size="sm" variant="outline" className={WRAP} onClick={() => onFix(fix)}>{fix.label}</Button>
    : <button type="button" onClick={() => onFix(fix)} className="self-start text-[12.5px] underline underline-offset-2">{fix.label}</button>;
}

/**
 * `answeredBelow` names the fixes an editor right under the list carries out
 * (the caller draws it): those causes say their sentence and draw no action, so
 * the editor's own button is the one primary action.
 */
export function CauseList({ causes, onFix, answeredBelow }: {
  causes: WithheldCause[];
  onFix?: (fix: CauseFix) => void;
  answeredBelow?: (fix: CauseFix) => boolean;
}) {
  const groups = causeGroups(causes).map((g) => (g.fix && answeredBelow?.(g.fix) ? { ...g, fix: null } : g));
  const primary = groups.findIndex((g) => g.fix && g.fix.kind !== "text");
  return (
    <ul className="flex flex-col gap-3">
      {groups.map((g, i) => (
        <li key={`${g.headline}-${i}`} className="flex min-w-0 flex-col gap-1">
          <p className="leading-snug">{groupSentence(g)}</p>
          {subjectsOf(g) && <p className="text-[12.5px] break-words text-muted-foreground">{subjectsOf(g)}</p>}
          {g.fix && <FixAction fix={g.fix} primary={i === primary} onFix={onFix} />}
        </li>
      ))}
    </ul>
  );
}
