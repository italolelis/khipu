"use client";

/* ---------------------------------------------------------------------------
   One reading of a Tax year's forms, for filing (#46): built to sit beside the
   tax office's own software. The reading's forms on the left, the current line
   spotlit on top with its figure to copy, every line of the form under it.

   KEYBOARD FIRST, because the other hand is on the filing tool: up and down (or
   j and k) move between lines, c copies the figure, space ticks the line as
   entered. Ignored while typing in a field or inside the drawer.

   THE FORM IS `?form=`, A FILTER ON THIS TAB, naming one form instance by its
   `ref` (`V@property:12` for one property's Anlage V). A bare form key opens that
   form's first instance; a form of another reading, or none at all, falls back
   to the reading's first form (ADR-0030: a reading is never nothing). The
   spotlight resets when the form changes, by keying the pane.

   A FIGURE THAT IS NOT THERE SAYS WHY. A withheld line spotlights its reason and
   the one action that fills it; in the list it is marked "Needs you" or "No
   figure yet", never a dash standing in for a number.

   A CERTIFICATE LINE ASKS FOR ITS DOCUMENT (#43, `PackLine.figureFrom`). With no
   entry the spotlight offers "Copy from <document>" and the input where the figure
   would be; with one it shows it, and Khipu's own sum checks it underneath.
--------------------------------------------------------------------------- */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Empty } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import {
  ChangedSinceFiled, CopyButton, EnteredTick, LineDrawer, Progress, ProvenanceMark, type Pack,
} from "@/components/tax/parts";
import { lineLabel, useLineMark } from "@/components/tax/line";
import { formTitle, showsCents } from "@/lib/tax/pack";
import { copyText } from "@/components/tax/copy";
import { causeSummary } from "@/lib/tax/causes";
import { cn } from "@/lib/utils";
import type { PackForm } from "@/lib/tax/pack";
import type { FormNeed, FormReading } from "@/lib/tax/types";
import { ClassificationTask } from "@/components/tax/classify";
import { CopyFromEntry, CrossCheckNote, DiffersMark } from "@/components/tax/certificate"; // #43

export function TaxFiling({ pack, reading, below, assist }: {
  pack: Pack; reading: FormReading; below?: ReactNode;
  /** The page's one Assist (the Employment reading's work expense proposals), drawn below the figures. */
  assist?: ReactNode;
}) {
  const params = useSearchParams();
  const forms = pack.forms.filter((f) => f.reading === reading);
  const wanted = params.get("form");
  const form = forms.find((f) => f.ref === wanted) ?? forms.find((f) => f.key === wanted) ?? forms[0];

  if (!form) {
    return (
      <Page assist={assist} hero={<Hero label={`Tax year ${pack.year}`} value={0} note={<span className="font-mono text-[12px]">forms in this reading</span>} />}>
        <Empty>{pack.country.name}&apos;s pack declares no form for this reading.</Empty>
        {below}
      </Page>
    );
  }
  return <FilingPane key={form.ref} pack={pack} forms={forms} form={form} reading={reading} below={below} assist={assist} />;
}

function FilingPane({ pack, forms, form, reading, below, assist }: {
  pack: Pack; forms: PackForm[]; form: PackForm; reading: FormReading; below?: ReactNode; assist?: ReactNode;
}) {
  const lines = form.lines;
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const { mark, pending, problem } = useLineMark(pack.year);
  const cur = lines[at];
  const opened = lines.find((l) => l.key === open);
  /* EVERY SECURITY THIS READING'S LINES WAIT ON, ONCE: the same ones withhold
     several lines on several forms, so the task is the reading's, not a line's. */
  const toClassify = [...new Map(forms.flatMap((f) => f.lines).flatMap((l) => l.derived.needs ?? [])
    .filter((n): n is Extract<FormNeed, { kind: "tax-classification" }> => n.kind === "tax-classification")
    .map((n) => [n.securityId, n])).values()];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.closest("[role=dialog]"))) return;
      if (e.metaKey || e.ctrlKey || e.altKey || lines.length === 0) return;
      const line = lines[at]!;
      if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); setAt((i) => Math.min(lines.length - 1, i + 1)); }
      if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
      if (e.key === " " && pending === null) { e.preventDefault(); void mark(line.key, { entered: !line.entered }); }
      if (e.key === "c" && line.figure !== null) void navigator.clipboard?.writeText(copyText(line.figure, pack.locale, showsCents(line)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <Page
      assist={assist}
      hero={<Hero label={formTitle(form)}
        value={<>{form.entered} <span className="text-muted-foreground">of {lines.length}</span></>}
        note={<span className="font-mono text-[12px]">entered · {form.plain} · {pack.year}</span>} />}
    >
      {toClassify.length > 0 && <ClassificationTask year={pack.year} needs={toClassify} />}
      <div className="grid gap-5 lg:grid-cols-[200px_1fr]">
        <nav aria-label="Forms" className="flex flex-row gap-1 overflow-x-auto lg:sticky lg:top-4 lg:flex-col lg:self-start">
          {forms.map((f) => {
            const on = f.ref === form.ref;
            return (
              <Link key={f.ref} href={`/tax/${pack.year}/${reading}?form=${encodeURIComponent(f.ref)}`} scroll={false}
                aria-current={on ? "page" : undefined}
                className={cn("flex shrink-0 flex-col gap-1.5 rounded-lg px-3 py-2", on ? "bg-surface-2" : "hover:bg-surface-2/60")}>
                <span className={cn("text-[13px]", on && "font-medium")}>{f.name}</span>
                {f.subject && <span className="-mt-1 text-[11.5px] text-muted-foreground">{f.subject.name}</span>}
                <Progress done={f.entered} total={f.lines.length} />
              </Link>
            );
          })}
        </nav>

        {!cur ? (
          <Empty>No line on {form.name} is prepared yet. Each arrives with the rule that works it out.</Empty>
        ) : (
          <div className="flex flex-col gap-4">
            {/* The spotlight: the line being typed, big enough to read across the screen. */}
            <div className="flex flex-col gap-3 rounded-2xl bg-card p-5 ring-1 ring-border">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  {/* An earlier year's number is a hint, so it is smaller and quieter than this year's. */}
                  {lineLabel(cur) && (
                    <span className={cn("font-mono text-muted-foreground", cur.line !== null ? "text-[12px]" : "text-[11px] opacity-80")}>{lineLabel(cur)}</span>
                  )}
                  <ProvenanceMark line={cur} />
                  <ChangedSinceFiled line={cur} />
                </span>
                <EnteredTick on={cur.entered} disabled={pending !== null}
                  onToggle={() => void mark(cur.key, { entered: !cur.entered })} />
              </div>
              <p className="text-[15px] font-medium">{cur.plain}</p>
              {cur.official && <p lang={pack.locale} className="-mt-2 text-[12.5px] text-muted-foreground italic">{cur.official}</p>}
              {cur.figure !== null ? (
                <div className="flex items-center gap-2">
                  <span className="tnum font-display text-[40px] leading-none"><Money n={cur.figure} currency={pack.currency} decimals={showsCents(cur)} /></span>
                  <CopyButton value={cur.figure} locale={pack.locale} cents={showsCents(cur)} />
                </div>
              ) : cur.figureFrom ? (
                /* Keyed by the line, so moving the spotlight starts a fresh entry. */
                <CopyFromEntry key={cur.key} year={pack.year} currency={pack.currency} line={cur} heading={false} />
              ) : cur.causes.length > 0 && (
                /* ONE LINE HERE, the whole list in the drawer: the same paragraph twice was what the reader saw. */
                <p className="text-[13px]">{causeSummary(cur.causes)}</p>
              )}
              <CrossCheckNote line={cur} currency={pack.currency} />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span className="hidden sm:inline">↑ ↓ move · c copy · space tick</span>
                <button type="button" onClick={() => setOpen(cur.key)} className="hover:text-foreground">How it was worked out →</button>
              </div>
              {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
            </div>

            <ul className="flex flex-col">
              {lines.map((l, i) => (
                <li key={l.key}>
                  <button type="button" onClick={() => setAt(i)} onDoubleClick={() => setOpen(l.key)}
                    aria-current={i === at ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
                      i === at ? "bg-surface-2" : "hover:bg-surface-2/60",
                      l.entered && "text-muted-foreground",
                    )}>
                    <span className="w-8 shrink-0 font-mono text-[11.5px] text-muted-foreground">
                      {l.line ?? (l.earlier ? <span className="opacity-70" title={lineLabel(l)} aria-label={lineLabel(l)}>{l.earlier.line}*</span> : "")}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px]">{l.plain}</span>
                    {/* The reader's own figure is marked in the list too, not only when spotlit. */}
                    {l.provenance === "OVERRIDE" && <ProvenanceMark line={l} />}
                    <ChangedSinceFiled line={l} />
                    <DiffersMark line={l} />
                    {l.figure !== null
                      ? <span className="tnum text-[13px]"><Money n={l.figure} currency={pack.currency} decimals={showsCents(l)} /></span>
                      : <ProvenanceMark line={l} />}
                    {l.entered ? <span className="w-4 text-[12px]" aria-label="Entered">✓</span> : <ChevronRight className="size-4 text-muted-foreground" aria-hidden />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {below}
      {opened && <LineDrawer pack={pack} line={opened} formName={formTitle(form)} onClose={() => setOpen(null)} />}
    </Page>
  );
}
