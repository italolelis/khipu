"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useRouter } from "next/navigation";
import type { StageColours, WrappedCard } from "@/wrapped/types";
import { STAGE_CSS, stageVars } from "@/wrapped/stage";
/* --- #160 --- */
import { ShareSheet, type ShareItem } from "./ShareSheet";
/* --- end #160 --- */

/* ---------------------------------------------------------------------------
   The story player (#152, proposal § 10): the mechanics, and nothing visual.

   A DESIGN DRAWS CARDS, THIS PLAYS THEM. Progress bars that are tab buttons (tap
   one to jump), tap zones (the left 30% goes back), arrow keys and space, hold to
   pause, Escape or the close button back to Insights, autoplay at about seven
   seconds a card, a polite live region that names each card, and "How we know"
   behind a button. Nothing here knows what a cord is.

   EVERY CARD IS IN THE MARKUP, AND ALL BUT ONE ARE `hidden`. So the server's HTML
   is the whole story for a reader with no script, the render test can read every
   card, and un-hiding a card restarts its CSS entrance without a class to toggle.

   TIME IS KEPT IN A REF AND DRAWN BY HAND. The progress bar moves every frame;
   putting the elapsed time in state would re-render the story sixty times a
   second. The frame loop writes the current bar's width directly, and React
   never renders a width it would then fight with (each bar's style is constant).
   Every timer and frame is armed in an effect or a handler, never inside a state
   updater: StrictMode runs updaters twice and the timer doubles
   (`react-hazards.test.ts`).

   REDUCED MOTION is the design's stylesheet's business (it turns the entrances
   off). The story still advances on its own, because the pause button and space
   bar stop it, and WCAG asks for exactly that of anything that moves for longer
   than five seconds.
--------------------------------------------------------------------------- */

/** How long a card plays when it does not say: the prototype's, which read comfortably in testing. */
export const DWELL_MS = 7000;
/** How long a press must last to count as a hold rather than a tap. */
const HOLD_MS = 220;

const ICON = {
  pause: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2" /><rect x="14" y="5" width="4" height="14" rx="1.2" /></svg>,
  play: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>,
  /* --- #160 --- */
  share: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L8 8m4-4l4 4M6 12v6.5A1.5 1.5 0 0 0 7.5 20h9a1.5 1.5 0 0 0 1.5-1.5V12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>,
  /* --- end #160 --- */
  close: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" /></svg>,
  how: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" fill="none" /><path d="M12 11v6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /><circle cx="12" cy="7.6" r="1.3" /></svg>,
};

const surfaceVars = (c: WrappedCard) => ({
  "--wr-bg": c.surface.bg, "--wr-fg": c.surface.fg, "--wr-muted": c.surface.muted, "--wr-accent": c.surface.accent,
}) as CSSProperties;

export function Player({ cards, label, closeHref, designCss, designVersion, stage, share }: {
  cards: WrappedCard[];
  /** The story's accessible name: "Your 2026, wrapped". */
  label: string;
  closeHref: string;
  designCss: string;
  designVersion: string;
  /** The design's frame colours: the stage's sheet names none of its own. */
  stage: StageColours;
  /* --- #160 --- */
  /** The share sheet's year, and each card's items by card id: a card absent here has no image to share. */
  share?: { year: number; cards: Readonly<Record<string, ShareItem[]>> };
  /* --- end #160 --- */
}) {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [how, setHow] = useState(false);
  const [held, setHeld] = useState(false);
  /* --- #160 --- */
  const [sharing, setSharing] = useState(false);
  /* --- end #160 --- */
  const story = useRef<HTMLDivElement>(null);
  const fills = useRef<(HTMLElement | null)[]>([]);
  const elapsed = useRef(0);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const holding = useRef(false);
  const card = cards[index]!;
  /* --- #160 --- */
  const shareItems = card.shareable ? share?.cards[card.id] : undefined;
  /* --- end #160 --- */

  const go = useCallback((delta: number) => {
    setHow(false);
    const next = index + delta;
    if (next < 0) {
      // Back from the first card replays it rather than doing nothing.
      elapsed.current = 0;
      return;
    }
    if (next >= cards.length) {
      setPlaying(false);
      return;
    }
    setIndex(next);
  }, [index, cards.length]);

  /* A new card: its bar starts empty, the ones before it are full. Written by hand
     because the frame loop below owns these widths. */
  useEffect(() => {
    elapsed.current = 0;
    fills.current.forEach((f, i) => { if (f) f.style.width = i < index ? "100%" : "0%"; });
  }, [index]);

  /* The clock. Runs only while playing, not held and not reading "How we know". */
  useEffect(() => {
    if (!playing || held || how || sharing) return;
    const dwell = card.dwell ?? DWELL_MS;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      elapsed.current += now - last;
      last = now;
      const fill = fills.current[index];
      if (fill) fill.style.width = `${Math.min(100, (elapsed.current / dwell) * 100)}%`;
      if (elapsed.current >= dwell) go(1);
      else frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, held, how, sharing, index, card, go]);

  /* Keys, on the document, so they work wherever focus is inside the page. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
      /* --- #160 --- the sheet owns the keys while it is open; it closes itself on Escape */
      if (sharing) return;
      /* --- end #160 --- */
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === " " && !target?.closest?.("button, a")) { e.preventDefault(); setPlaying((p) => !p); }
      else if (e.key === "Escape") { if (how) setHow(false); else router.push(closeHref); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [go, how, router, closeHref, sharing]);

  /* Focus the story so the arrow keys work at once, without a focus ring nobody
     asked for: `focusVisible: false` is a hint browsers honour or ignore. */
  useEffect(() => {
    story.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, []);
  useEffect(() => () => clearTimeout(holdTimer.current), []);

  const fromControl = (e: PointerEvent) => (e.target as HTMLElement).closest("button, a, [data-how]") !== null;
  const onDown = (e: PointerEvent) => {
    if (fromControl(e)) return;
    holding.current = false;
    clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => { holding.current = true; setHeld(true); }, HOLD_MS);
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (fromControl(e)) return;
    clearTimeout(holdTimer.current);
    if (holding.current) { holding.current = false; setHeld(false); return; }
    const r = e.currentTarget.getBoundingClientRect();
    go(e.clientX - r.left < r.width * 0.3 ? -1 : 1);
  };
  const onLeave = () => {
    clearTimeout(holdTimer.current);
    if (holding.current) { holding.current = false; setHeld(false); }
  };

  return (
    <div className="wr-stage" style={stageVars(stage)}>
      <style href="wrapped-stage" precedence="default">{STAGE_CSS}</style>
      <style href={`wrapped-design-${designVersion}`} precedence="default">{designCss}</style>
      <div ref={story} className="wr-story" role="region" aria-roledescription="story" aria-label={label}
        tabIndex={-1} style={surfaceVars(card)} data-held={held ? "" : undefined}
        onPointerDown={onDown} onPointerUp={onUp} onPointerLeave={onLeave} onPointerCancel={onLeave}>
        <div className="wr-bars" role="tablist" aria-label="Cards">
          {cards.map((c, i) => (
            <button key={c.id} type="button" role="tab" id={`wr-tab-${c.id}`} aria-controls={`wr-card-${c.id}`}
              aria-selected={i === index} aria-label={`Card ${i + 1}: ${c.title}`}
              onClick={() => { setHow(false); setIndex(i); }}>
              <span><i ref={(el) => { fills.current[i] = el; }} style={{ width: "0%" }} /></span>
            </button>
          ))}
        </div>
        <Link href={closeHref} className="wr-icon wr-close" aria-label="Close Wrapped">{ICON.close}</Link>

        {cards.map((c, i) => (
          <section key={c.id} id={`wr-card-${c.id}`} data-slot="wrapped-card" data-card={c.id}
            role="tabpanel" aria-labelledby={`wr-tab-${c.id}`} hidden={i !== index}
            data-shareable={c.shareable ? "" : undefined}
            className={`wr-card wr-card-${c.id}`} style={surfaceVars(c)}>
            {c.body}
            <ul className="sr-only">{c.srList.map((l) => <li key={l}>{l}</li>)}</ul>
            <div data-how="" id={`wr-how-${c.id}`} className="wr-how" hidden={!(how && i === index)}>
              <p className="wr-how-title">How we know</p><p>{c.how}</p>
            </div>
          </section>
        ))}

        <div className="wr-actions">
          <button type="button" className="wr-icon" aria-label="How we know" aria-expanded={how}
            aria-controls={`wr-how-${card.id}`} onClick={() => setHow((h) => !h)}>{ICON.how}</button>
          <button type="button" className="wr-icon" aria-label={playing ? "Pause" : "Play"}
            onClick={() => setPlaying((p) => !p)}>{playing ? ICON.pause : ICON.play}</button>
          {/* --- #160 --- */}
          {share ? (
            <button type="button" className="wr-pill" data-slot="wrapped-share" hidden={!shareItems}
              data-share-card={shareItems ? card.id : undefined}
              data-share-items={(shareItems ?? []).map((i) => i.fact).join(" ")}
              aria-haspopup="dialog" onClick={() => { setHow(false); setSharing(true); }}>
              {ICON.share}<span>Share</span>
            </button>
          ) : null}
          {/* --- end #160 --- */}
        </div>
        <p className="sr-only" aria-live="polite">{`Card ${index + 1} of ${cards.length}: ${card.title}`}</p>
      </div>
      {/* --- #160 --- outside the story, so a press on the sheet is not a tap that turns the card */}
      {share && shareItems && sharing ? (
        <ShareSheet key={card.id} year={share.year} card={card.id} items={shareItems}
          onClose={() => { setSharing(false); story.current?.focus({ preventScroll: true }); }} />
      ) : null}
      {/* --- end #160 --- */}
    </div>
  );
}
