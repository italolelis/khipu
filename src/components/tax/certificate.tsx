"use client";

/* ---------------------------------------------------------------------------
   A CERTIFICATE LINE ON SCREEN (#43, `FormLine.figureFrom`): a figure the reader
   copies from a document they hold, with Khipu's own sum as the check beside it.
   Generic: it reads `PackLine.figureFrom` and `PackLine.crossCheck`, and knows no
   country or document.

   THE ENTRY IS THE PRIMARY ACTION, NOT THE WAY OUT. On an ordinary line the
   reader's own figure is "Use a different figure", last in the drawer, because
   Khipu's is the one expected. Here the document's figure is the one expected,
   so the card and the drawer lead with "Copy from <document>" and the input.

   THE CHECK IS SAID, NEVER RESOLVED. A difference between the reader's figure and
   Khipu's sum is shown in the warning tone with its amount, and neither figure
   moves (AGENTS.md: if two sources disagree, surface the conflict). When Khipu has
   no sum it says so in one sentence, and the reasons stay folded behind it:
   filling them improves the check, and they no longer stand in front of the line.
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { NumberInput } from "@/components/ui/number-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { TONE_TEXT } from "@/components/ui/tone";
import { parseAmount } from "@/lib/money/parse";
import { cn } from "@/lib/utils";
import type { PackLine } from "@/lib/tax/pack";
import { useLineMark } from "./line";

/**
 * "Copy from <document>", the figure input and Save; Clear once a figure is
 * entered. `id` is where a cause's "Copy it from…" scrolls to and focuses.
 */
export function CopyFromEntry({ year, currency, line, id, heading = true }: {
  year: number;
  currency: string;
  line: PackLine;
  id?: string;
  /** The drawer heads it like its other sections; the card says it inline. */
  heading?: boolean;
}) {
  const { mark, pending, problem } = useLineMark(year);
  const [text, setText] = useState(line.override !== null ? String(line.override) : "");
  const parsed = parseAmount(text).value;
  if (!line.figureFrom) return null;
  /* A colon, because the label is a document title that starts with a capital. */
  const title = `Copy from: ${line.figureFrom.label}`;
  return (
    <section id={id} className="flex min-w-0 flex-col gap-2">
      {heading
        ? <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
        : <p className="text-[13px]">{title}</p>}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {/* SIGNED: a net of gains and losses is negative in a year that lost. */}
        <NumberInput signed value={text} onValueChange={setText} placeholder="Figure on the document"
          aria-label={title} className="h-8 w-44 max-w-full" />
        <Button size="sm" variant="outline" disabled={parsed === null || pending !== null}
          onClick={() => { if (parsed !== null) void mark(line.key, { override: parsed }); }}>
          Save
        </Button>
        {line.override !== null && (
          <Button size="sm" variant="ghost" disabled={pending !== null}
            onClick={() => { setText(""); void mark(line.key, { override: null }); }}>
            Clear
          </Button>
        )}
      </div>
      <AmountEcho text={text} currency={currency} />
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </section>
  );
}

/**
 * Khipu's own sum against the reader's figure, in one line: "Khipu's own sum:
 * €X", then "matches", or the difference in the warning tone, or "Khipu can't
 * check it" when there is no sum. Null on an ordinary line.
 */
export function CrossCheckNote({ line, currency, className }: { line: PackLine; currency: string; className?: string }) {
  const c = line.crossCheck;
  if (!c) return null;
  if (c.kind === "withheld") return <p className={cn("text-[12.5px] text-muted-foreground", className)}>{c.text}</p>;
  return (
    <p className={cn("text-[12.5px] text-muted-foreground", className)}>
      Khipu&apos;s own sum: <Money n={c.khipu} currency={currency} decimals={line.cents} />.
      {c.difference === 0 && <> It matches.</>}
      {c.difference !== null && c.difference !== 0 && (
        <span className={TONE_TEXT.warn}>
          {" "}Yours is <Money n={Math.abs(c.difference)} currency={currency} decimals /> {c.difference > 0 ? "higher" : "lower"}.
          {" "}Check the document and Khipu&apos;s workings; neither figure is changed.
        </span>
      )}
    </p>
  );
}

/** "Differs" in a list of lines, so a disagreement is not only visible once the line is opened. */
export function DiffersMark({ line }: { line: PackLine }) {
  const c = line.crossCheck;
  if (c?.kind !== "known" || c.difference === null || c.difference === 0) return null;
  return <span className={cn("text-[11px]", TONE_TEXT.warn)}>Differs from Khipu</span>;
}
