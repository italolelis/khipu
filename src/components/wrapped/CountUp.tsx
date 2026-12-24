"use client";
import { animate, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { countable, frameOf } from "@/lib/wrapped/count-up";

/* ---------------------------------------------------------------------------
   A card's big figure, counting up to itself when its card comes into view
   (proposal § 10: "figures count up, all honouring reduced motion").

   THE SERVER'S MARKUP IS THE FINAL FIGURE. `text` is rendered as it is, so the
   page with no script, a reader with reduced motion and the render tests all
   read the real value; the count is drawn over it on the client and ends on the
   same text. React never renders an intermediate value: the frames are written
   to React's own text node directly, as the player's progress bar is, so a count
   is not sixty re-renders of the story a second. Its `nodeValue`, not the span's
   `textContent`: that would swap the node React holds for a new one.

   IN VIEW, NOT ON MOUNT. Every card is in the markup and all but one are hidden,
   so a count started on mount would have finished long before its card showed.
   A card un-hidden comes into view, and the count starts again each time, as the
   design's CSS entrances do.

   `delay` is in seconds, so a design can start the count with its own entrance.
--------------------------------------------------------------------------- */

/** How long a figure takes to count: long enough to read as counting, short enough to finish before the card's lines rise. */
const COUNT_S = 1.1;

export function CountUp({ text, delay = 0 }: { text: string; delay?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref);
  const reduced = useReducedMotion();

  useEffect(() => {
    const node = ref.current?.firstChild;
    const c = countable(text);
    if (!(node instanceof Text) || !inView || reduced || !c) return;
    node.nodeValue = frameOf(c, 0);
    const run = animate(0, c.value, {
      duration: COUNT_S, delay, ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => { node.nodeValue = frameOf(c, v); },
      onComplete: () => { node.nodeValue = text; },
    });
    return () => { run.stop(); node.nodeValue = text; };
  }, [text, delay, inView, reduced]);

  return <span ref={ref} data-count-up="">{text}</span>;
}
