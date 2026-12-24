"use client";

/* ---------------------------------------------------------------------------
   A Tax year's documents (#46): the statements and papers its lines rest on, to
   gather before filing or hand to an advisor.

   THE CHECKLIST IS THE PACK'S, NOT A LIST SOMEBODY KEEPS. A document is here
   because a line in this year's pack rests on it, so a year with no letting has
   no lease to find. Ticking it as gathered and writing where it is (a note) are
   the reader's marks, kept per year.
--------------------------------------------------------------------------- */

import { useState } from "react";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Empty, Section } from "@/components/ui/section";
import { inputClass } from "@/components/ui/field";
import { EnteredTick, type Pack } from "@/components/tax/parts";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import { markTaxDocument } from "@/app/tax/actions";
import type { PackDocument } from "@/lib/tax/pack";
import type { TaxDocumentChange } from "@/services/tax";

/* ONLY WHAT IS DRAWN CROSSES TO THE BROWSER: the whole Pack was nine tenths of this
   page's HTML (#138). The type stops a new read; the server half builds the object. */
export function TaxDocuments({ pack }: { pack: Pick<Pack, "year" | "documents"> }) {
  const refresh = useRefresh();
  const [editing, setEditing] = useState<PackDocument | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const gathered = pack.documents.filter((d) => d.gathered).length;

  const mark = async (key: string, change: TaxDocumentChange) => {
    setPending(key);
    setProblem(null);
    const r = await callAction(() => markTaxDocument(pack.year, key, change));
    setPending(null);
    if (r.kind !== "done") { setProblem(r.message); return false; }
    if (!r.value.ok) { setProblem(r.value.message); return false; }
    refresh();
    return true;
  };

  return (
    <Page
      hero={<Hero label="Documents"
        value={<>{gathered} <span className="text-muted-foreground">of {pack.documents.length}</span></>}
        note={<span className="font-mono text-[12px]">gathered · {pack.year}</span>} />}
    >
      <Section title="To keep or hand over" description="What this year's lines rest on. Tick one once you have it, and note where it is.">
        {pack.documents.length === 0 ? (
          <Empty>No document is asked for yet. One appears here when a line that rests on it is in this year&apos;s pack.</Empty>
        ) : (
          <ul className="-mx-2 flex flex-col">
            {pack.documents.map((d) => (
              /* `data-record`: one row per document the pack asks for, so its length is
                 the reader's data and the word budget in `tests/smoke.spec.ts` skips it. */
              <li key={d.key} data-record className="flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-surface-2">
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px]">{d.label}{d.subject && <span className="text-muted-foreground">, {d.subject.name}</span>}</span>
                  <span className="block text-[12px] text-muted-foreground">{d.why}</span>
                  {d.note && <span className="mt-0.5 block text-[12px]">{d.note}</span>}
                </span>
                <Button size="xs" variant="ghost" onClick={() => setEditing(d)}>{d.note ? "Edit note" : "Add note"}</Button>
                <EnteredTick on={d.gathered} disabled={pending !== null}
                  onToggle={() => void mark(d.key, { gathered: !d.gathered })} />
              </li>
            ))}
          </ul>
        )}
        {problem && <p role="alert" className="mt-2 text-[12px] text-destructive">{problem}</p>}
      </Section>
      {editing && (
        <NoteDrawer doc={editing} onClose={() => setEditing(null)}
          onSave={async (note) => { if (await mark(editing.key, { note })) setEditing(null); }} />
      )}
    </Page>
  );
}

function NoteDrawer({ doc, onClose, onSave }: {
  doc: PackDocument; onClose: () => void; onSave: (note: string | null) => Promise<void>;
}) {
  const [note, setNote] = useState(doc.note ?? "");
  return (
    <Drawer label={`Note on ${doc.label}`} title={doc.label} description={doc.why} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[13px]" onSubmit={(e) => { e.preventDefault(); void onSave(note.trim() || null); }}>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Where it is, or anything to remember</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={cn(inputClass, "h-auto py-2")} />
        </label>
        <Button type="submit" size="sm" className="w-fit">Save note</Button>
      </form>
    </Drawer>
  );
}
