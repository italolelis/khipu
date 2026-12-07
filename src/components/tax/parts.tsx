"use client";

/* ---------------------------------------------------------------------------
   The pieces every Tax reading shares (#46): the progress bar, the entered tick,
   the copy button, the provenance mark, and the right-side drawer that explains
   one line.

   THE DRAWER IS SHARED ON PURPOSE. The Overview, the filing view and a later
   slice's "needs you" list all open the same line, and the explanation of a Form
   input (how it was worked out, what it rests on, the reader's own figure beside
   Khipu's) must read the same wherever it is opened from. Layout around it is the
   reading's; the drawer is the line's.

   EVERY WRITE IS AN ACTION, then `useRefresh()`, the pattern the rest of the app
   uses: the server's pack is the truth, and the screen re-reads it rather than
   patching a copy.
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Check, Copy, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Drawer } from "@/components/ui/drawer";
import { Info } from "@/components/ui/info";
import { Money } from "@/components/ui/money";
import { NumberInput } from "@/components/ui/number-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { parseAmount } from "@/lib/money/parse";
import { cn } from "@/lib/utils";
import { showsCents, type PackLine } from "@/lib/tax/pack";
import type { TaxPack } from "@/services/tax";
import { copyText } from "./copy";
import { lineLabel, useLineMark } from "./line";
import { LineNeeds } from "./needs"; // #47
import { CauseList } from "./causes";
import type { CauseFix } from "@/lib/tax/types";
import { CLASSIFY_ID } from "./classify";
import { CopyFromEntry, CrossCheckNote } from "./certificate"; // #43

/* Where a fix in the cause list scrolls to: the editors a line asks for, and the reader's own figure. */
const NEEDS_ID = "line-needs";
const OVERRIDE_ID = "line-override";

export type Pack = Extract<TaxPack, { kind: "PACK" }>;

export function Progress({ done, total, className }: { done: number; total: number; className?: string }) {
  /* A FORM WITH NO LINES IS AN EMPTY BAR, not a division by zero reaching a style. */
  const pct = total > 0 ? (done / total) * 100 : 0;
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)} aria-hidden>
      <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function CopyButton({ value, locale, cents = true }: { value: number; locale: string; cents?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy figure"
      title={`Copy ${copyText(value, locale, cents)}`}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(copyText(value, locale, cents));
        setDone(true);
        /* Armed in the handler, never inside a state updater (react-hazards). */
        setTimeout(() => setDone(false), 1200);
      }}
      className="inline-grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

export function EnteredTick({ on, onToggle, disabled }: { on: boolean; onToggle: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={on ? "Entered" : "Mark as entered"}
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      className={cn(
        "inline-grid size-5 shrink-0 place-items-center rounded-full ring-1 transition-colors disabled:opacity-50",
        on ? "bg-foreground text-background ring-foreground" : "ring-border hover:ring-foreground/40",
      )}
    >
      {on && <Check className="size-3" />}
    </button>
  );
}

/**
 * Which figure a line carries, in words. "Your figure" is the one that matters:
 * a reader's override outranks Khipu's, and the page must never let the two be
 * mistaken for each other.
 */
export function ProvenanceMark({ line }: { line: PackLine }) {
  if (line.provenance === "OVERRIDE") return <Badge variant="outline" className="text-[10.5px]">Your figure</Badge>;
  if (line.needsReader) return <Badge variant="outline" className="text-[10.5px] text-muted-foreground">Needs you</Badge>;
  if (line.provenance === "WITHHELD") return <Badge variant="outline" className="text-[10.5px] text-muted-foreground">No figure yet</Badge>;
  return <Badge variant="secondary" className="text-[10.5px]">Derived</Badge>;
}


/**
 * A line's figure is not the one filed (#51). Said as a badge in lists and as the
 * filed figure beside the current one in the drawer: something to tell the tax
 * office, so it is named in those words and never left as a colour.
 */
export function ChangedSinceFiled({ line }: { line: PackLine }) {
  if (!line.sinceFiling) return null;
  return <Badge variant="outline" className="text-[10.5px]">Changed since filed</Badge>;
}

function SinceFilingSection({ pack, line }: { pack: Pack; line: PackLine }) {
  const s = line.sinceFiling;
  if (!s || !pack.filing) return null;
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3">
      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Changed since you filed</h3>
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5">
        <dt className="text-muted-foreground">Filed <Dt iso={pack.filing.filedOn} /></dt>
        <dd>
          {s.was !== null
            ? <Money n={s.was} currency={pack.currency} decimals />
            : <span className="text-muted-foreground">{s.added ? "This line was not in the filing" : "No figure yet"}</span>}
        </dd>
        <dt className="text-muted-foreground">Now</dt>
        <dd>
          {line.figure !== null
            ? <Money n={line.figure} currency={pack.currency} decimals={showsCents(line)} />
            : <span className="text-muted-foreground">No figure yet</span>}
        </dd>
      </dl>
      <p className="text-muted-foreground">Tell the tax office if this matters to what you sent.</p>
    </section>
  );
}

/** Rows shown before the rest fold into "N more". A year of monthly rows fits; daily rewards do not. */
const SOURCES_SHOWN = 8;

/**
 * HOW A FIGURE WAS WORKED OUT, AS ONE PRESENTATION: the rows it was summed from,
 * the first few and a count of the rest, with a total; then short notes, one idea
 * each. The owner saw every staking reward twice, once as a sentence and once as
 * a table row, and five paragraphs of statute under them. The statutes are under
 * Authority now, and a pack writes the rows once, as sources.
 */
export function Workings({ workings, sources, currency }: {
  workings: string[];
  sources: Array<{ label: string; amount: number }>;
  currency: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? sources : sources.slice(0, SOURCES_SHOWN);
  const hidden = sources.length - shown.length;
  const total = sources.reduce((n, s) => n + s.amount, 0);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">How it was worked out</h3>
      {sources.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-lg ring-1 ring-border">
          {shown.map((s, i) => (
            <li key={`${s.label}:${i}`} className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-1.5">
              <span className="min-w-0 break-words">{s.label}</span>
              <span className="tnum shrink-0"><Money n={s.amount} currency={currency} decimals /></span>
            </li>
          ))}
          {hidden > 0 && (
            <li className="px-3 py-1.5">
              <button type="button" className="text-muted-foreground underline underline-offset-2" onClick={() => setAll(true)}>
                {hidden} more
              </button>
            </li>
          )}
          {sources.length > 1 && (
            <li className="flex items-baseline justify-between gap-3 px-3 py-1.5 font-medium">
              <span>Total, {sources.length} rows</span>
              <span className="tnum shrink-0"><Money n={total} currency={currency} decimals /></span>
            </li>
          )}
        </ul>
      )}
      {workings.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-4 marker:text-muted-foreground">
          {workings.map((w) => <li key={w} className="leading-snug">{w}</li>)}
        </ul>
      )}
    </section>
  );
}

export function LineDrawer({ pack, line, formName, onClose }: {
  pack: Pack;
  line: PackLine;
  formName: string;
  onClose: () => void;
}) {
  const { mark, pending, problem } = useLineMark(pack.year);
  const [text, setText] = useState(line.override !== null ? String(line.override) : "");
  const parsed = parseAmount(text).value;
  const documents = pack.documents.filter((d) => line.documents.includes(d.key));
  const d = line.derived;

  /* The editors drawn in this drawer. A cause whose fix is one of them says its
     sentence and leaves the action to the editor below it, so there is one
     button for one job rather than a button that scrolls to a button. */
  const editors = new Set((d.needs ?? []).map((n) => n.kind));
  const answeredBelow = (fix: CauseFix) => fix.kind === "need" && fix.need !== "tax-classification" && editors.has(fix.need);
  const authorities = line.authority.split("; ").filter(Boolean);
  /* #43: A CERTIFICATE LINE's figure is copied from a document, so the entry leads
     and Khipu's sum, with everything that fills it, is the check folded under it. */
  const certified = line.figureFrom !== null;
  const onFix = (fix: CauseFix) => {
    /* THE CLASSIFICATION TASK IS THE READING'S, not the drawer's: close and go to it. */
    if (fix.kind === "need" && fix.need === "tax-classification") {
      onClose();
      requestAnimationFrame(() => document.getElementById(CLASSIFY_ID)?.scrollIntoView({ block: "start", behavior: "smooth" }));
      return;
    }
    const target = document.getElementById(fix.kind === "override" ? OVERRIDE_ID : NEEDS_ID);
    target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (fix.kind === "override") target?.querySelector("input")?.focus();
  };
  const why = d.kind === "withheld" && (
    <CauseList causes={d.causes} answeredBelow={answeredBelow} onFix={onFix} />
  );
  const needs = d.needs && d.needs.length > 0 && <div id={NEEDS_ID} className="min-w-0"><LineNeeds needs={d.needs} /></div>;
  const workings = d.kind === "known" && (d.workings.length > 0 || d.sources.length > 0) && (
    <Workings workings={d.workings} sources={d.sources} currency={pack.currency} />
  );

  /* THE ORDER IS THE READER'S QUESTIONS, in turn: what is the figure (or why is
     there none), what do I do, how was it worked out, what does it rest on. The
     reader's own figure is last: it is the way out, not the way through. On a
     certificate line it is the way through, so it comes second, and Khipu's
     working moves under the check. */
  return (
    <Drawer
      label={[formName, lineLabel(line)].filter(Boolean).join(", ")}
      title={<span className="flex items-center gap-2">{line.plain}<Info label={line.plain}>{line.explanation}</Info></span>}
      description={<span className="text-[11.5px] text-muted-foreground">{[formName, lineLabel(line)].filter(Boolean).join(" · ")}</span>}
      onClose={onClose}
    >
      <div className="flex min-w-0 flex-col gap-6 overflow-x-hidden text-[13px]">
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3">
            {line.figure !== null
              ? <span className="tnum font-display text-[32px] leading-none"><Money n={line.figure} currency={pack.currency} decimals={showsCents(line)} /></span>
              : <span className="text-muted-foreground">No figure yet</span>}
            {line.figure !== null && <CopyButton value={line.figure} locale={pack.locale} cents={showsCents(line)} />}
          </div>
          {line.override !== null && !certified && (
            <p className="text-[12px] text-muted-foreground">
              Your own figure.{" "}
              {d.kind === "known" ? <>Khipu derived <Money n={d.value} currency={pack.currency} decimals />.</> : "Khipu could not derive one."}
            </p>
          )}
        </div>

        <SinceFilingSection pack={pack} line={line} />

        {certified ? (
          <>
            {/* #43: THE DOCUMENT'S FIGURE IS THE PRIMARY ACTION, then Khipu's check of it. */}
            <CopyFromEntry year={pack.year} currency={pack.currency} line={line} id={OVERRIDE_ID} />
            <section className="flex min-w-0 flex-col gap-2 rounded-lg bg-surface-2 p-3">
              <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Khipu&apos;s check</h3>
              <CrossCheckNote line={line} currency={pack.currency} className="text-[13px] text-foreground" />
              {(why || needs || workings) && (
                <details className="min-w-0">
                  <summary className="cursor-pointer text-[12.5px] text-muted-foreground">
                    {d.kind === "withheld" ? "What Khipu's sum is waiting on" : "How Khipu's sum was worked out"}
                  </summary>
                  <div className="flex min-w-0 flex-col gap-4 pt-3">{why}{needs}{workings}</div>
                </details>
              )}
            </section>
          </>
        ) : (
          <>
            {/* WHY, ONCE, AS A LIST: the card shows one line of it, the drawer the whole. */}
            {why && <div className="rounded-lg bg-surface-2 p-3">{why}</div>}

            {/* THE PRIMARY ACTION, right under the cause it answers: one form, one Save (#47). */}
            {needs}

            {workings}
          </>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Authority</h3>
          <ul className="flex flex-col gap-0.5 text-[12.5px]">
            {authorities.map((a) => <li key={a}>{a}</li>)}
          </ul>
          {line.official && <p lang={pack.locale} className="text-[12.5px] text-muted-foreground italic">On the form: {line.official}</p>}
          {documents.length > 0 && (
            <ul className="flex flex-col gap-1 pt-1">
              {documents.map((doc) => (
                <li key={doc.key} className="flex items-center gap-2"><FileText className="size-3.5 shrink-0 text-muted-foreground" />{doc.label}</li>
              ))}
            </ul>
          )}
        </section>

        {/* THE READER'S OWN FIGURE, KEPT BESIDE KHIPU'S. An override outranks the
            derived figure on the form, and the derived one stays on file so the
            disagreement is visible rather than overwritten (AGENTS.md: a manual
            figure outranks a computed one). */}
        {!certified && <section id={OVERRIDE_ID} className="flex flex-col gap-2">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Use a different figure</h3>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {/* SIGNED (#47): a net of gains and losses is negative in a year that lost. */}
            <NumberInput signed value={text} onValueChange={setText} placeholder="Your figure" aria-label="Your figure" className="h-8 w-40 max-w-full" />
            <Button size="sm" variant="outline" disabled={parsed === null || pending !== null}
              onClick={() => { if (parsed !== null) void mark(line.key, { override: parsed }); }}>
              Save
            </Button>
            {line.override !== null && (
              <Button size="sm" variant="ghost" disabled={pending !== null}
                onClick={() => { setText(""); void mark(line.key, { override: null }); }}>
                Use Khipu&apos;s figure
              </Button>
            )}
          </div>
          <AmountEcho text={text} currency={pack.currency} />
          <p className="text-[12px] text-muted-foreground">Khipu keeps its own figure beside yours.</p>
          {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
        </section>}
      </div>
    </Drawer>
  );
}
