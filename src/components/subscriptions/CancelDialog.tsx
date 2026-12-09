"use client";
import { useEffect, useState, useTransition } from "react";
import { Check, Copy, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { draftCancellation } from "@/app/subscriptions/actions";
import type { Letter } from "@/lib/subscriptions/letter";
import { Dt, WithDates } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   Help with the cancelling, which is the mechanical part people get wrong.

   IT DRAFTS, IT DOES NOT SEND. Sending a cancellation on someone's behalf from a
   dashboard is not a thing this app should do — the consequences are contractual
   and the provider's own route is theirs to define. What it can do is get the
   date right, quote the contract, and say plainly that a notice period usually
   runs from when the letter ARRIVES rather than when it was sent, which is the
   detail that turns a timely cancellation into a late one.

   GERMAN AS WELL AS ENGLISH, because a Kündigungsfrist is a German legal concept
   and a notice written in English to a German provider starts by arguing about
   its own validity.

   The warnings are shown ABOVE the text, not below it. Anything qualifying a
   document has to be read before the document, or it is read after the document
   has already been sent.
--------------------------------------------------------------------------- */

/* ITS OWN COMPONENT so a test can hand it warnings: the dialog fetches the
   letter after mounting, so a server render of it has none (#35). The builder
   writes ISO into these sentences. */
export function CancelWarnings({ warnings }: { warnings: string[] }) {
  return warnings.map((w) => (
    <Callout key={w} variant="warn"><WithDates text={w} /></Callout>
  ));
}

export function CancelDialog({
  id, name, cancelUrl, onClose,
}: {
  id: number;
  name: string;
  cancelUrl: string | null;
  onClose: () => void;
}) {
  const [language, setLanguage] = useState<"en" | "de">("en");
  const [letter, setLetter] = useState<Letter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await draftCancellation(id, language);
      if (r.ok) { setLetter(r.letter); setError(null); } else { setError(r.message); }
    });
  }, [id, language]);

  const copy = async () => {
    if (!letter) return;
    await navigator.clipboard.writeText(`${letter.subject}\n\n${letter.body}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/40 p-4">
      <div
        role="dialog" aria-modal aria-label={`Cancel ${name}`}
        className="flex max-h-[92vh] w-full max-w-xl flex-col gap-3 overflow-y-auto rounded-2xl border border-border bg-popover p-5 shadow-xl"
      >
        <div>
          <h2 className="text-[15px] font-semibold">Cancel {name}</h2>
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            A notice with the dates already worked out. Nothing is sent — copy it and send it
            yourself, so you keep the record of what went out and when.
          </p>
        </div>

        {cancelUrl && (
          <a
            href={cancelUrl} target="_blank" rel="noreferrer noopener"
            className="flex items-center gap-1.5 self-start text-[12.5px] text-[var(--brand)] underline underline-offset-2"
          >
            <ExternalLink className="size-3.5" /> Open their cancellation page
          </a>
        )}

        <div className="flex items-center gap-1.5">
          {(["en", "de"] as const).map((l) => (
            <Button
              key={l} size="sm" variant={language === l ? "secondary" : "ghost"}
              disabled={pending} onClick={() => setLanguage(l)}
            >
              {l === "en" ? "English" : "Deutsch"}
            </Button>
          ))}
          {pending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
        </div>

        {error && <p className="text-[12px] text-destructive">{error}</p>}

        {/* Read before the letter, not after it has been sent. */}
        {letter && <CancelWarnings warnings={letter.warnings} />}

        {letter && (
          <>
            {letter.arriveBy && (
              <div className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-[12.5px]">
                Must reach them by <strong><Dt iso={letter.arriveBy} /></strong>
                {letter.effectiveOn && <> · ends the contract from <strong><Dt iso={letter.effectiveOn} /></strong></>}
              </div>
            )}

            <div className="flex flex-col gap-1">
              <span className="text-[11.5px] font-medium">Subject</span>
              <input
                readOnly value={letter.subject}
                className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-[12.5px]"
              />
            </div>

            <textarea
              readOnly value={letter.body} rows={16}
              aria-label="Cancellation notice"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-[11.5px] leading-relaxed"
            />
          </>
        )}

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
          <Button size="sm" onClick={copy} disabled={!letter}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
    </div>
  );
}
