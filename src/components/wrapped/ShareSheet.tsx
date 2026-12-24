"use client";
import { useEffect, useRef, useState } from "react";

/* ---------------------------------------------------------------------------
   The share sheet (#160, proposal § 11): what goes on the image, its size, and
   how it leaves.

   ONE CARD'S IMAGE. The sheet opens on the card the reader was on and offers that
   card's items only (`SHARE_ALLOW_LIST` names the cards each may go on); the
   summary's sheet offers them all.

   THE IMAGE IS THE SERVER'S. The preview is the PNG the route draws
   (`/insights/wrapped/{year}/share?card=…`), from the allow-listed paths ticked
   here and nothing else, so what the reader sees is exactly what they would send.
   The items come from `src/wrapped/share/` (labels) and the snapshot (only what
   this year has); the names and the counts that say most start unticked.

   IT LEAVES THROUGH THE READER'S DEVICE, NEVER A LINK. Where the browser can share
   files (`navigator.canShare({ files })`, phones mostly), one button opens the
   system share sheet with the PNG. Elsewhere (Firefox, most desktops) the sheet
   offers "Copy image" and "Download". There is no public URL to hand out: the
   route answers only the signed-in reader.

   DESIGN-AGNOSTIC LIKE THE PLAYER: it knows paths and labels, never what a figure
   means. Its colours are the stage's (`src/wrapped/stage.ts`).
--------------------------------------------------------------------------- */

export type ShareItem = { fact: string; label: string; ticked: boolean };
type Size = "story" | "square";

const SIZES: { size: Size; label: string; width: number; height: number }[] = [
  { size: "story", label: "Story 9:16", width: 1080, height: 1920 },
  { size: "square", label: "Post 1:1", width: 1080, height: 1080 },
];

/** Whether this browser can hand a PNG to the system share sheet. False on the server. */
function canShareFiles(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function" || typeof File === "undefined") return false;
  try {
    return navigator.canShare({ files: [new File([""], "wrapped.png", { type: "image/png" })] });
  } catch {
    return false;
  }
}

export function ShareSheet({ year, card, items, onClose }: { year: number; card: string; items: ShareItem[]; onClose: () => void }) {
  const [size, setSize] = useState<Size>("story");
  const [on, setOn] = useState<Set<string>>(() => new Set(items.filter((i) => i.ticked).map((i) => i.fact)));
  const [native] = useState(canShareFiles);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  /* A modal <dialog>: the browser traps focus in it and makes the story behind it
     inert, which a div with `aria-modal` only claims. */
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open && typeof d.showModal === "function") d.showModal();
    heading.current?.focus();
  }, []);

  const ticked = items.filter((i) => on.has(i.fact)).map((i) => i.fact);
  const query = new URLSearchParams({ card, size, on: ticked.join(",") });
  const src = `/insights/wrapped/${year}/share?${query.toString().replace(/%2C/g, ",")}`;
  const name = `khipu-wrapped-${year}-${card}-${size}.png`;
  const dims = SIZES.find((s) => s.size === size)!;

  const png = async (): Promise<Blob> => {
    const r = await fetch(src, { cache: "no-store" });
    if (!r.ok) throw new Error(`the image did not draw (${r.status})`);
    return r.blob();
  };

  /** Run one hand-off, saying what happened in the status line. */
  const run = (what: () => Promise<string>) => async () => {
    setBusy(true);
    setStatus("");
    try {
      setStatus(await what());
    } catch (e) {
      /* Dismissing the system sheet is the reader changing their mind, not an error. */
      setStatus((e as Error).name === "AbortError" ? "" : `That did not work: ${(e as Error).message}.`);
    } finally {
      setBusy(false);
    }
  };

  const share = run(async () => {
    const file = new File([await png()], name, { type: "image/png" });
    await navigator.share({ files: [file] });
    return "";
  });
  const copy = run(async () => {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      throw new Error("this browser cannot copy an image, so download it instead");
    }
    /* A promise inside the item, so Safari still counts the press as the gesture that allowed the copy. */
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
    return "Image copied.";
  });
  const download = run(async () => {
    const url = URL.createObjectURL(await png());
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return "Image downloaded.";
  });

  const toggle = (fact: string) => setOn((prev) => {
    const next = new Set(prev);
    if (next.has(fact)) next.delete(fact); else next.add(fact);
    return next;
  });

  return (
    <dialog ref={dialog} className="wr-sheet" aria-labelledby="wr-sheet-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="wr-sheet-inner">
        <div className="wr-sheet-preview" style={{ aspectRatio: `${dims.width} / ${dims.height}` }}>
          {/* A plain <img>: a private PNG the route draws per request, with nothing for next/image to optimise. */}
          <img data-slot="share-preview" src={src} alt={`The image you would share, ${dims.label}`} width={dims.width} height={dims.height} />
        </div>
        <div className="wr-sheet-controls">
          <h2 id="wr-sheet-title" ref={heading} tabIndex={-1}>{card === "summary" ? "Share your year" : "Share this card"}</h2>
          <p className="wr-sheet-muted">Only what you tick goes on the image. Never an amount, a merchant or an account.</p>
          <div className="wr-sheet-sizes" role="group" aria-label="Size">
            {SIZES.map((s) => (
              <button key={s.size} type="button" aria-pressed={size === s.size} onClick={() => setSize(s.size)}>{s.label}</button>
            ))}
          </div>
          {items.length ? <ul className="wr-sheet-items">
            {items.map((i) => (
              <li key={i.fact} data-slot="share-item">
                <label><input type="checkbox" checked={on.has(i.fact)} onChange={() => toggle(i.fact)} /> {i.label}</label>
              </li>
            ))}
          </ul> : null}
          {native ? (
            <>
              <button type="button" className="wr-sheet-primary" disabled={busy} onClick={share}>Share…</button>
              <p className="wr-sheet-muted wr-sheet-small">Opens your device&apos;s share sheet.</p>
            </>
          ) : (
            <>
              <div className="wr-sheet-handoff">
                <button type="button" className="wr-sheet-primary" disabled={busy} onClick={copy}>Copy image</button>
                <button type="button" disabled={busy} onClick={download}>Download</button>
              </div>
              <p className="wr-sheet-muted wr-sheet-small">This browser cannot share files, so copy the image or download it.</p>
            </>
          )}
          <p className="wr-sheet-status" role="status">{status}</p>
          <button type="button" className="wr-sheet-close" onClick={onClose}>Close</button>
        </div>
      </div>
    </dialog>
  );
}
