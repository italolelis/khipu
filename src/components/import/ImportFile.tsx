"use client";
import { useRef, useState, useTransition } from "react";
import {
  ArrowRight, Check, FileUp, Loader2, Minus, Plus, RotateCcw, TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { DataTable } from "@/components/ui/data-table";
import { commitStatement, stageStatement, type PreviewResult } from "@/app/import/actions";
import { pct } from "@/lib/format";
import { WithAmounts } from "@/components/ui/money";
import { cn } from "@/lib/utils";

/* Who already has a day, in the words `lib/sources/spans.ts` § routeLabel uses.
   Repeated rather than imported: that module reads the adapter registry, which
   is server code. A Statement import is never covered by another Statement. */
const COVERED_BY = {
  api: "the bank's own connection",
  aggregator: "the bank connection",
  statement: "an earlier statement",
} as const;

/* ---------------------------------------------------------------------------
   Drop a file, see what it would change, then agree to it.

   The preview is not a summary written for the occasion — it is the real
   import, executed inside a transaction and rolled back. What it shows is
   therefore what will happen, by construction, rather than by two code paths
   agreeing with each other.

   The share-count diff is the part that matters. Holdings are replaced per
   source, so a truncated export quietly halves a position and every figure
   derived from it stays entirely plausible.

   THE INSTITUTION IS ASKED FIRST, AND IT USED TO BE OFFERED LAST. The control
   was at the bottom, labelled "If detection fails, force the source" — a
   sentence written for whoever wrote the detector. It is now the beginner's way
   to say which bank they are holding a file from, which is the question that
   unlocks the only per-bank help this app has: `setupHint`, written and reviewed
   for five institutions and rendered nowhere until now. A field five adapters
   populate was decorative for as long as nothing read it.

   ONE HINT, FOR ONE INSTITUTION — the one detected from the dropped file, or the
   one named by hand, and nothing at all before either has happened. Five sets of
   export instructions on screen at once is the generic paragraph again, longer:
   a reader looking for their own bank reads four other banks' first.

   AND THE PREVIEW PROMISE IS MADE EXACTLY ONCE. It was made twice in different
   words on one screen, in the drop zone and again beside the commit button, which
   reads as marketing rather than as the guarantee it actually is. It survives
   where a reader meets it before acting — with the file still in their hand.
--------------------------------------------------------------------------- */

export type FileSource = {
  id: string; name: string; kind: string; setupHint: string;
  /** Only a format Khipu defines itself has one: a blank file to fill in. */
  template?: { href: string; fileName: string; label: string };
};

const STATUS_TONE: Record<string, string> = {
  new: "var(--pos)", changed: "var(--chart-4)",
  removed: "var(--neg)", unchanged: "var(--muted-foreground)",
};

/**
 * Whose export instructions belong on screen: the detected institution, the one
 * chosen by hand, or nobody.
 *
 * ONE SOURCE OR NONE, IN THE RETURN TYPE. "Exactly one hint at a time" is the
 * whole of the ticket, and a component that filtered a list could satisfy it
 * today and stop tomorrow; a nullable single value cannot render two. It is also
 * the only part of this decision a test without a browser can reach, since
 * `detected` and `forced` are both client state.
 *
 * DETECTED BEATS CHOSEN, because the file is evidence and the dropdown is a
 * guess. They agree whenever both are set, and that is enforced rather than
 * assumed: naming a source re-previews the loaded file through it, so `detected`
 * comes back as the id just chosen. See `chooseSource`, which exists because the
 * first version of this only NEARLY agreed — a source named after a preview left
 * the old adapter's hint on screen and its plan under a commit that would have
 * used the new one. The order therefore decides one thing only: what shows after
 * an auto-detected drop, where the file is the better authority on what the file
 * is.
 */
export function hintSource(
  sources: FileSource[], detected: string | null, forced: string,
): FileSource | null {
  const id = detected ?? forced;
  // An id no adapter claims shows nothing rather than throwing: `forced` comes
  // from this list, but `detected` comes back from the server.
  return id ? sources.find((x) => x.id === id) ?? null : null;
}

export function ImportFile({ sources }: { sources: FileSource[] }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [forced, setForced] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [done, setDone] = useState<{ ok: boolean; message: string; warnings?: string[] } | null>(null);
  const [pending, start] = useTransition();

  /* ---------------------------------------------------------------------
     A QUEUE, because some banks only export one month at a time.

     Nubank has no API and no date-range export: a year of history is twelve
     separate files, arriving by email. Uploading them one at a time, with a
     preview to confirm between each, is twelve round trips of clicking
     through a screen you have already read.

     But "nothing is written until you have seen what it would change" is the
     rule this whole screen exists to enforce, and a queue that commits
     silently would delete it. So the FIRST file is always previewed and
     committed by hand. Only then is skipping the rest offered — by which
     point you have seen exactly what a file of this shape does to your data,
     and choosing to trust the next eleven is an informed decision rather than
     a default.
  --------------------------------------------------------------------- */
  const [queue, setQueue] = useState<File[]>([]);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);

  const reset = () => {
    setFile(null); setPreview(null); setDone(null); setQueue([]); setBatch(null);
  };

  /* THE SOURCE IS PASSED, NOT READ OUT OF THE CLOSURE. `sourceId` defaults to
     the current `forced`, and `chooseSource` overrides it — a `setForced` in the
     same tick does not update the value these would close over, and this is the
     one place where sending the OLD id would mean previewing a parse other than
     the one about to be committed. */
  const previewOf = async (f: File, sourceId = forced) => {
    const fd = new FormData();
    fd.set("file", f);
    if (sourceId) fd.set("sourceId", sourceId);
    return stageStatement(fd);
  };

  /* THE FILE GOES UP ONCE. A file that was previewed carries its `stagedId`, and
     the commit applies the bytes the server stored for it — not whatever this
     browser would send a second time. A file still in the queue has not been
     staged, so it is staged here and committed straight away: the reader chose
     to trust the rest after seeing what the first one did. */
  const commitOne = async (f: File, sourceId = forced, stagedId?: string) => {
    let id = stagedId;
    if (!id) {
      const staged = await previewOf(f, sourceId);
      if (!staged.ok) return { ok: false, message: staged.message };
      id = staged.stagedId;
    }
    return commitStatement(id);
  };

  /* ---------------------------------------------------------------------
     NAMING A SOURCE RE-PREVIEWS THE FILE, and without this the one guarantee
     this screen exists for was breakable in four clicks.

     Leave the picker on auto, drop an Amex export that mis-detects as ING, read
     ING's plan, then correct the picker to American Express. `preview` still held
     ING's plan and `commitStatement` was sent `sourceId=amex` — so pressing
     Import wrote an Amex parse nobody had previewed, under a screen still
     showing what a different adapter would have done. "Nothing is written until
     you have seen what it would change" has to survive the reader disagreeing
     with the detection, which is exactly when they touch this control.

     So the plan on screen is always a plan for the parse that would be
     committed. It also makes `hintSource`'s ordering true rather than nearly
     true: after this the detected id IS the chosen one, so "detected beats
     chosen" can no longer show a hint that contradicts the reader.
  --------------------------------------------------------------------- */
  const chooseSource = (id: string) => {
    setForced(id);
    setDone(null);
    if (!file) return;
    start(async () => setPreview(await previewOf(file, id)));
  };

  /** Take the next file off the queue and show what it would do. */
  const advance = (rest: File[]) => start(async () => {
    const [next, ...after] = rest;
    setQueue(after);
    if (!next) { setFile(null); setPreview(null); return; }
    setFile(next);
    setPreview(await previewOf(next));
  });

  const inspect = (files: File[]) => start(async () => {
    setDone(null); setBatch(null);
    // Oldest first, so a running balance is built in the order it happened
    // and the newest month's closing balance is the one that survives.
    const ordered = [...files].sort((a, b) => a.name.localeCompare(b.name));
    const [first, ...rest] = ordered;
    if (!first) return;
    setFile(first);
    setQueue(rest);
    setPreview(await previewOf(first));
  });

  const commit = () => start(async () => {
    if (!file) return;
    const r = await commitOne(file, forced, preview?.ok ? preview.stagedId : undefined);
    setDone(r);
    if (!r.ok) return;
    if (queue.length) advance(queue);
    else { setFile(null); setPreview(null); }
  });

  /** Import everything still queued, having seen what one of them does. */
  const commitRest = () => start(async () => {
    const all = file ? [file, ...queue] : [...queue];
    setQueue([]);
    let ok = 0;
    const warnings: string[] = [];
    for (const [i, f] of all.entries()) {
      setBatch({ done: i, total: all.length });
      const r = await commitOne(f);
      if (r.ok) ok++;
      // Named, because "3 of 12 failed" without saying which is unactionable.
      else warnings.push(`${f.name}: ${r.message}`);
      for (const w of r.warnings ?? []) warnings.push(`${f.name}: ${w}`);
    }
    setBatch(null);
    setFile(null); setPreview(null);
    setDone({
      ok: ok === all.length,
      message: ok === all.length
        ? `Imported ${ok} files.`
        : `Imported ${ok} of ${all.length}. The rest are listed below.`,
      warnings,
    });
  });

  if (!sources.length) return null;

  const plan = preview?.ok ? preview.plan : null;
  const changed = plan?.holdings.filter((h) => h.status !== "unchanged") ?? [];

  const showing = hintSource(sources, preview?.ok ? preview.adapter.id : null, forced);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <label htmlFor="import-source" className="text-muted-foreground">
          Which bank or broker is this from?
        </label>
        <select
          id="import-source"
          value={forced} onChange={(e) => chooseSource(e.target.value)}
          disabled={pending}
          className="rounded border border-border bg-background px-2 py-1 text-[12px]"
        >
          {/* THE DEFAULT STAYS THE DEFAULT. Detection handles every source here,
              and naming one by hand is what a reader does when it fails or when
              they want the instructions before they have the file. */}
          <option value="">Work it out from the file</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>

      {/* NO `title`, SO NOTHING FOLDS. A titled `Callout` collapses its body, and
          this body is the point — a beginner who has just named their bank should
          not have to ask a second time. The name is inside the sentence rather
          than above it for the same reason, and because it is how a mis-detected
          file is caught: instructions for a bank you have never used are more
          legible than an adapter id. */}
      {showing && (
        <Callout variant="info">
          <strong>{showing.name}</strong> — {showing.setupHint}
          {showing.template && (
            <>
              {" "}
              <a href={showing.template.href} download={showing.template.fileName} className="underline">
                {showing.template.label}
              </a>
              .
            </>
          )}
        </Callout>
      )}

      {!plan && (
        <div
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault(); setDrag(false);
            const fs = [...e.dataTransfer.files];
            if (fs.length) inspect(fs);
          }}
          onClick={() => input.current?.click()}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-8 text-center transition-colors",
            drag ? "border-foreground bg-surface-2" : "border-border hover:border-muted-foreground",
          )}
        >
          {pending
            ? <Loader2 className="size-5 animate-spin text-muted-foreground" />
            : <FileUp className="size-5 text-muted-foreground" />}
          <p className="text-[13px] font-medium">
            {pending ? "Reading…" : "Drop statement exports here, or click to choose"}
          </p>
          {/* THE ONE PLACE THE PROMISE IS MADE, and it is a guarantee rather than
              a paragraph: what a statement export is, that several at once is
              fine, that detection happens and where parsing happens were four
              claims about mechanism in front of a reader who wanted to know
              whether this was safe. The per-institution hint above says the part
              that was actually useful, for their bank rather than in the
              abstract. */}
          <p className="text-[11.5px] leading-relaxed text-muted-foreground">
            Nothing is written until you have seen what it would change.
          </p>
          <input
            ref={input} type="file" multiple className="sr-only"
            /* `.ofx` was missing, which greyed out the file this app asks for
               by name: the Nubank OFX carries the currency, the balance and a
               stable id, and its CSV carries none of them. An accept list is a
               filter on what the user can even choose, so anything an adapter
               can parse belongs in it. */
            accept=".csv,text/csv,.ofx,application/x-ofx"
            onChange={(e) => {
              const fs = [...(e.target.files ?? [])];
              if (fs.length) inspect(fs);
              e.target.value = "";
            }}
          />
        </div>
      )}

      {preview && !preview.ok && <Callout variant="warn"><WithAmounts text={preview.message} /></Callout>}

      {plan && preview?.ok && (
        <div className="flex flex-col gap-3.5 rounded-xl bg-surface-2 px-4 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[13px] font-semibold">
              {preview.adapter.name} — {file?.name}
            </span>
            <Badge variant="outline">nothing written yet</Badge>
            {queue.length > 0 && (
              // Position in the queue, so a long import has an end in sight
              // rather than feeling like it might go on for ever.
              <Badge variant="secondary" className="font-normal">
                {queue.length} more waiting
              </Badge>
            )}
            <Button size="sm" variant="ghost" className="ml-auto" onClick={reset} disabled={pending}>
              <RotateCcw className="size-3.5" /> Start over
            </Button>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-4">
            <Figure label="New transactions" value={plan.summary.inserted} tone="pos" />
            <Figure label="Already present" value={plan.summary.existing} />
            <Figure label="Marked internal" value={plan.summary.internal} />
            <Figure
              label="Uncategorised" value={plan.summary.uncategorised}
              tone={plan.summary.uncategorised > 0 ? "warn" : "default"}
            />
          </div>

          {plan.range && (
            <p className="text-[12px] text-muted-foreground">
              Covers <span className="font-medium tnum text-foreground">{plan.range.from}</span> to{" "}
              <span className="font-medium tnum text-foreground">{plan.range.to}</span>
              {plan.accounts.some((a) => a.isNew) && (
                <> · creates {plan.accounts.filter((a) => a.isNew).length} new account(s)</>
              )}
            </p>
          )}

          {plan.covered?.length > 0 && (
            /* #84, ADR-0015: each Route owns the days it delivered, so rows on a day
               another Route already brought are left out rather than compared. `?.`
               because a preview staged before the field existed is stored JSON. */
            <Callout variant="info">
              {plan.summary.coveredRows} row{plan.summary.coveredRows === 1 ? " is" : "s are"} left out,
              on days already in Khipu from another route:
              <ul className="mt-1 list-disc pl-4">
                {plan.covered.map((c) => (
                  <li key={`${c.accountId}-${c.route}`}>
                    {c.account}: <span className="tnum">{c.from}</span> to{" "}
                    <span className="tnum">{c.to}</span>, covered by {COVERED_BY[c.route]}
                  </li>
                ))}
              </ul>
            </Callout>
          )}

          {plan.extendsHistoryTo && (
            <Callout variant="info">
              This reaches further back than anything already stored, to{" "}
              <strong>{plan.extendsHistoryTo}</strong>. Positions reconstructed from a shorter
              export were understated; importing this should correct them.
            </Callout>
          )}

          {changed.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-[12px] font-semibold">
                {changed.length} position{changed.length === 1 ? "" : "s"} will change
              </p>
              <DataTable
                rows={changed}
                rowKey={(h) => h.isin ?? h.name}
                pageSize={8}
                columns={[
                  {
                    key: "name", header: "Position",
                    sort: (h) => h.name, search: (h) => `${h.name} ${h.isin ?? ""}`,
                    render: (h) => (
                      <div>
                        <div className="max-w-[16rem] truncate">{h.name}</div>
                        {h.isin && <div className="text-[10.5px] text-muted-foreground">{h.isin}</div>}
                      </div>
                    ),
                  },
                  {
                    key: "before", header: "Now", align: "right",
                    render: (h) => (
                      <span className="text-muted-foreground">
                        {h.before?.toLocaleString(undefined, { maximumFractionDigits: 4 }) ?? "—"}
                      </span>
                    ),
                  },
                  {
                    key: "after", header: "After", align: "right",
                    render: (h) => (
                      <span className="font-semibold">
                        {h.after?.toLocaleString(undefined, { maximumFractionDigits: 4 }) ?? "—"}
                      </span>
                    ),
                  },
                  {
                    key: "status", header: "", align: "right",
                    render: (h) => (
                      <span
                        className="inline-flex items-center gap-1 text-[11.5px] font-semibold"
                        style={{ color: STATUS_TONE[h.status] }}
                      >
                        {h.status === "new" ? <Plus className="size-3" />
                          : h.status === "removed" ? <Minus className="size-3" />
                          : <ArrowRight className="size-3" />}
                        {h.deltaPct !== undefined ? pct(h.deltaPct, 0) : h.status}
                      </span>
                    ),
                  },
                ]}
              />
              {changed.some((h) => h.status === "removed" || (h.deltaPct ?? 0) < -1) && (
                <Callout variant="warn">
                  Some positions shrink or disappear. Correct if you sold them — a sign of a
                  truncated export if you did not. Holdings are replaced wholesale per source,
                  so this file becomes the whole truth for {preview.adapter.name}.
                </Callout>
              )}
            </div>
          )}

          {plan.summary.warnings.length > 0 && (
            <ul className="flex flex-col gap-1">
              {plan.summary.warnings.map((w, i) => (
                <li key={i} className="flex gap-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  <TriangleAlert className="mt-0.5 size-3 shrink-0 text-[var(--chart-4)]" aria-hidden />
                  <WithAmounts text={w} />
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={commit} disabled={pending}>
              {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              Import {plan.summary.inserted} transaction{plan.summary.inserted === 1 ? "" : "s"}
            </Button>
            {queue.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => advance(queue)} disabled={pending}>
                Skip this one
              </Button>
            )}
            {/* THE SECOND STATEMENT OF THE SAME PROMISE IS GONE. It said
                re-importing is safe because rows already present are matched —
                which is true, and which the "Already present" figure two lines
                above states as a number rather than as a reassurance. A promise
                repeated in different words 40cm from the first reads as sales
                copy and spends the trust the first one earned. */}
          </div>

          {queue.length > 0 && (
            /* Offered only once a file has been previewed, never before. By
               this point the reader has seen exactly what a file of this shape
               does, so trusting the rest is an informed choice — which is what
               the preview rule is actually for. */
            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
              <Button size="sm" variant="secondary" onClick={commitRest} disabled={pending}>
                {batch
                  ? `Importing ${batch.done + 1} of ${batch.total}…`
                  : `Import this and the remaining ${queue.length} without stopping`}
              </Button>
              <span className="text-[11.5px] text-muted-foreground">
                No further previews. Everything each file changes is still reported at the end.
              </span>
            </div>
          )}
        </div>
      )}

      {done && (
        <Callout variant={done.ok ? "info" : "warn"}>
          <span className={done.ok ? "font-medium text-[var(--pos)]" : undefined}><WithAmounts text={done.message} /></span>
          {done.warnings && done.warnings.length > 0 && (
            <ul className="mt-1.5 flex flex-col gap-1">
              {done.warnings.map((w, i) => (
                <li key={i} className="text-[11.5px] leading-relaxed text-muted-foreground">— <WithAmounts text={w} /></li>
              ))}
            </ul>
          )}
        </Callout>
      )}

    </div>
  );
}

function Figure({ label, value, tone = "default" }: {
  label: string; value: number; tone?: "default" | "pos" | "warn";
}) {
  return (
    <div className="rounded-lg bg-surface-2 px-3 py-2.5">
      <div className="text-[10px] tracking-wide text-muted-foreground uppercase">{label}</div>
      <div className={cn(
        "mt-0.5 text-[17px] font-semibold tnum",
        tone === "pos" && value > 0 && "text-[var(--pos)]",
        tone === "warn" && "text-[var(--chart-4)]",
      )}>
        {value.toLocaleString()}
      </div>
    </div>
  );
}
