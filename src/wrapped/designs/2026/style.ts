/* ---------------------------------------------------------------------------
   The 2026 cards' stylesheet.

   A STRING, NOT A .css IMPORT. The design is chosen at run time by the snapshot's
   `design_version`, so its styles travel with it; the player renders this through
   React's hoisted `<style href precedence>`, once per page. It also keeps the
   folder whole: everything the 2026 story looks like is in this directory, which
   is what a later ticket hashes.

   EVERY CLASS IS `wr-` PREFIXED. The page still loads the app's global sheet, and
   `.card` or `.figure` there would style these too.

   MOTION IS KEYFRAMES FROM AN INVISIBLE START TO THE ELEMENT'S OWN STYLE, never
   transitions toggled by a class. So a card plays its entrance each time the
   player un-hides it, with no script; a reader with reduced motion gets
   `animation: none`, which leaves every element exactly as styled; and the
   server's markup is already the finished card. Holding the story pauses the
   animations with it (`data-held`).

   FONTS ARE THE APP'S OWN (`--face-display`, `--face-sans`, set on <html> by the
   root layout), so the story makes no font request of its own. The share image
   (#160) needs TTF copies for Satori: `fonts/`, with their licences.
--------------------------------------------------------------------------- */
/* --- #158 --- */
import { animalCss } from "./animals";
/* --- end #158 --- */

export const css = `
.wr-card { background: var(--wr-bg); color: var(--wr-fg); font-family: var(--face-sans), system-ui, sans-serif; padding: 9cqh 7cqw 14cqh; display: flex; flex-direction: column; }
.wr-card h2 { font-family: var(--face-display), system-ui, sans-serif; font-weight: 600; font-size: 8.6cqw; line-height: 1.04; letter-spacing: -.025em; margin: 0; text-wrap: balance; }
.wr-card .wr-fig { font-family: var(--face-display), system-ui, sans-serif; font-weight: 600; letter-spacing: -.035em; line-height: .88; font-feature-settings: "tnum"; }
.wr-card .wr-lede { font-size: 4.4cqw; line-height: 1.35; margin: 1.4cqh 0 0; text-wrap: pretty; }
.wr-card .wr-small { font-size: 3.3cqw; line-height: 1.4; color: var(--wr-muted); margin: 1cqh 0 0; text-wrap: pretty; }
.wr-card .wr-foot { margin-top: auto; }
.wr-split { display: grid; grid-template-columns: 46% 1fr; gap: 3cqw; align-items: center; }
.wr-stack { display: flex; flex-direction: column; }
.wr-figure { position: relative; width: 100%; }
.wr-figure svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.wr-fl { position: absolute; transform: translate(-50%, 0); font-size: 3.3cqw; line-height: 1.15; white-space: nowrap; color: var(--wr-muted); font-variant-numeric: tabular-nums; }
.wr-fl.r { transform: translate(-100%, -50%); }
.wr-fl.c { transform: translate(-50%, 0); text-align: center; }
.wr-fl.b { font-weight: 600; color: var(--wr-fg); }
/* Two left anchors, because the cards meant two things by one. The travel and
   categories labels hang from their point ("l"); the merchant's knot rows are
   centred on it ("lm"), as "r" centres the money card's. Three lanes each wrote
   ".wr-fl.l", the last one in the file won, and the merchant's labels sat half
   a line below their knots. */
.wr-fl.l { transform: none; text-align: left; }
.wr-fl.lm { transform: translate(0, -50%); text-align: left; }

@keyframes wr-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@keyframes wr-fade { from { opacity: 0; } }
@keyframes wr-cinch { from { opacity: 0; transform: scale(1.9); } }
@keyframes wr-rise { from { opacity: 0; transform: translateY(1.2cqh); } }

.wr-cord path:first-child { stroke-dasharray: 1; stroke-dashoffset: 0; animation: wr-draw 1.2s cubic-bezier(.65,0,.35,1) var(--d, 0s) both; }
.wr-cord .wr-ply, .wr-fray { animation: wr-fade .5s ease calc(var(--d, 0s) + 1.1s) both; }
.wr-knot { transform-box: fill-box; transform-origin: center; animation: wr-cinch .5s cubic-bezier(.16,1,.3,1) calc(var(--d, 0s) + .9s) both; }
.wr-fl { animation: wr-fade .6s cubic-bezier(.16,1,.3,1) 1.1s both; }
.wr-rise { animation: wr-rise .7s cubic-bezier(.16,1,.3,1) var(--d, .1s) both; }

[data-held] .wr-card, [data-held] .wr-card * { animation-play-state: paused; }

@media (prefers-reduced-motion: reduce) {
  .wr-card, .wr-card * { animation: none !important; }
}

/* --- #158 --- the personality reveal and the animals */
.wr-personality { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
.wr-personality h2 { font-size: 13cqw; margin-top: 3cqh; }
.wr-personality .wr-lede { max-width: 72cqw; }
.wr-portrait { width: 64cqw; }
.wr-weave { position: relative; aspect-ratio: 1; }
.wr-weave > svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.wr-weave-in { position: absolute; inset: 7%; display: grid; place-items: center; }
.wr-traits { list-style: none; display: flex; flex-wrap: wrap; justify-content: center; gap: 2cqw; margin: 2.4cqh 0 0; padding: 0; }
.wr-traits li { border: 1px solid var(--wr-muted); border-radius: 999px; padding: .7cqh 3.4cqw; font-size: 3.8cqw; font-weight: 600; }
.wr-reveal { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; font-family: var(--face-display), system-ui, sans-serif; font-weight: 600; font-size: 9cqw; letter-spacing: -.02em; opacity: 0; visibility: hidden; animation: wr-reveal 1.9s ease both; }
.wr-revealed { animation: wr-rise .8s cubic-bezier(.16,1,.3,1) calc(1.6s + var(--d, 0s)) both; }
@keyframes wr-reveal { 0% { opacity: 0; visibility: visible; } 18%, 72% { opacity: 1; visibility: visible; } 100% { opacity: 0; visibility: hidden; } }
${animalCss}
/* --- end #158 --- */
/* --- #160 --- the summary */
.wr-sum-head { display: grid; grid-template-columns: 34cqw 1fr; gap: 5cqw; align-items: center; }
.wr-sum-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 5cqw; margin-top: 4cqh; }
.wr-sum-cols .wr-small { margin: 0; font-weight: 600; }
.wr-sum-cols ol, .wr-sum-cols ul { margin: 1cqh 0 0; padding: 0; list-style: none; display: grid; gap: 1.1cqh; font-size: 4.4cqw; line-height: 1.2; }
.wr-sum-cols ol { counter-reset: wr-n; }
.wr-sum-cols ol li { counter-increment: wr-n; }
.wr-sum-cols ol li::before { content: counter(wr-n); display: inline-block; width: 5cqw; font-weight: 600; color: var(--wr-accent); }
.wr-sum-cols b { font-weight: 600; }
.wr-sum-big { padding-top: 3cqh; border-top: 2px solid color-mix(in srgb, var(--wr-fg) 18%, transparent); }
.wr-sum-big .wr-fig { font-size: 15cqw; margin-top: 1cqh; color: var(--wr-accent); }
/* --- end #160 --- */
`;
