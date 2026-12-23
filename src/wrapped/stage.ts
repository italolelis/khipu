/* ---------------------------------------------------------------------------
   The frame around a Wrapped story: the stage, the bars, the buttons, and the
   screen before a year is wrapped.

   SHARED BY EVERY YEAR, so it is not in a design folder; HERE AND NOT IN
   `components/`, because it names colours. The app's colours are chosen in
   `tone.ts` and re-step for the dark theme; Wrapped's are not, on purpose. A story
   is drawn on its own dyed surfaces, the same in either theme, each one
   contrast-checked against its own text (`designs/<year>/surfaces.ts`), the way a
   printed page does not change when the reader's screen goes dark. So the story's
   colours are chosen in one place too, this directory, and the components that
   play it name none.

   Each piece takes the current card's colours through `--wr-fg` and `--wr-bg`, so
   the chrome is always readable on the surface beneath it. Touch targets are
   44px, and nothing sits under the buttons.
--------------------------------------------------------------------------- */

export const STAGE_CSS = `
.wr-stage { min-height: 100dvh; display: grid; place-items: center; padding: 16px; background: #17120F; }
.wr-story {
  position: relative; height: min(calc(100dvh - 32px), 900px); aspect-ratio: 9 / 16; border-radius: 16px; overflow: hidden;
  container-type: size; user-select: none; touch-action: manipulation; outline: none;
  box-shadow: 0 24px 64px rgba(0,0,0,.5); background: var(--wr-bg); color: var(--wr-fg);
}
.wr-story:focus-visible { outline: 3px solid #E8B04A; outline-offset: 4px; }
.wr-story button:focus-visible, .wr-story a:focus-visible { outline: 2.5px solid currentColor; outline-offset: 2px; }
@media (max-width: 560px) {
  .wr-stage { padding: 0; }
  .wr-story { height: 100dvh; width: 100vw; border-radius: 0; aspect-ratio: auto; }
}
.wr-card { position: absolute; inset: 0; overflow: hidden; }
.wr-card[hidden] { display: none; }
.wr-bars { position: absolute; z-index: 5; top: 1.2cqh; left: 3.5cqw; right: 15cqw; display: flex; gap: 1cqw; }
.wr-bars button { flex: 1; height: 28px; padding: 0; border: 0; background: none; display: grid; align-items: center; cursor: pointer; }
.wr-bars span { display: block; height: 4px; border-radius: 4px; background: color-mix(in srgb, var(--wr-fg) 28%, transparent); overflow: hidden; }
.wr-bars i { display: block; height: 100%; background: var(--wr-fg); }
.wr-icon { width: 44px; height: 44px; border: 0; border-radius: 999px; display: grid; place-items: center; padding: 0; cursor: pointer;
  background: color-mix(in srgb, var(--wr-fg) 14%, transparent); color: var(--wr-fg); }
.wr-icon svg { width: 22px; height: 22px; fill: currentColor; }
.wr-close { position: absolute; z-index: 6; top: .6cqh; right: 2.6cqw; background: none; }
.wr-actions { position: absolute; z-index: 6; left: 4cqw; right: 4cqw; bottom: 2.4cqh; display: flex; gap: 10px; align-items: center; }
.wr-how { position: absolute; z-index: 4; left: 4cqw; right: 4cqw; bottom: 11cqh; padding: 4cqw 5cqw; border-radius: 14px;
  background: var(--wr-fg); color: var(--wr-bg); font-size: 3.8cqw; line-height: 1.4; box-shadow: 0 10px 30px rgba(0,0,0,.25); }
.wr-how[hidden] { display: none; }
.wr-how p { margin: 0; }
.wr-how .wr-how-title { font-weight: 600; margin-bottom: 1cqh; }
.wr-pre { position: relative; width: min(100%, 520px); border-radius: 16px; padding: 40px 32px; background: #F3EAD9; color: #2A211B;
  font-family: var(--face-sans), system-ui, sans-serif; box-shadow: 0 24px 64px rgba(0,0,0,.5); }
.wr-pre h1 { font-family: var(--face-display), system-ui, sans-serif; font-weight: 600; font-size: 34px; line-height: 1.05; letter-spacing: -.02em; margin: 0; }
.wr-pre p { font-size: 16px; line-height: 1.5; margin: 14px 0 0; color: #5A4C40; }
.wr-pre .wr-pre-actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 28px; }
.wr-pre button { min-height: 44px; border: 0; border-radius: 999px; padding: 0 22px; font: inherit; font-weight: 600; background: #2A211B; color: #F3EAD9; cursor: pointer; }
.wr-pre button:disabled { opacity: .6; cursor: progress; }
.wr-pre a { color: #9E3B1B; font-weight: 600; min-height: 44px; display: inline-flex; align-items: center; }
.wr-pre [role="status"]:empty { display: none; }
/* --- #153 --- */
.wr-pre .wr-pre-sources { list-style: none; padding: 0; margin: 20px 0 0; display: grid; gap: 10px; }
.wr-pre .wr-pre-sources li { font-size: 15px; line-height: 1.45; color: #5A4C40; }
.wr-pre .wr-pre-sources strong { display: block; color: #2A211B; font-weight: 600; }
/* --- end #153 --- */
/* --- #160 --- the Share button and the share sheet */
.wr-pill { min-height: 44px; margin-left: auto; display: inline-flex; align-items: center; gap: 8px; padding: 0 18px 0 14px; border: 0; border-radius: 999px;
  font: inherit; font-weight: 600; cursor: pointer; background: color-mix(in srgb, var(--wr-fg) 14%, transparent); color: var(--wr-fg); }
.wr-pill[hidden] { display: none; }
.wr-pill svg { width: 20px; height: 20px; }
.wr-sheet { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; border: 0; padding: 20px;
  background: rgba(15,11,9,.97); color: #F3EAD9; font-family: var(--face-sans), system-ui, sans-serif; overflow: auto; }
.wr-sheet::backdrop { background: rgba(15,11,9,.6); }
.wr-sheet-inner { min-height: 100%; display: flex; gap: 28px; align-items: center; justify-content: center; flex-wrap: wrap; }
.wr-sheet-preview { height: min(calc(100dvh - 140px), 780px); max-width: calc(100vw - 40px); border-radius: 14px; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,.6); background: #2A211B; }
.wr-sheet-preview img { display: block; width: 100%; height: 100%; object-fit: contain; }
.wr-sheet-controls { width: 300px; max-width: 100%; }
.wr-sheet-controls h2 { margin: 0 0 6px; font-family: var(--face-display), system-ui, sans-serif; font-size: 24px; font-weight: 600; outline: none; }
.wr-sheet-muted { color: #B8AC9A; font-size: 14px; line-height: 1.45; margin: 0; }
.wr-sheet-small { font-size: 13px; margin-top: 8px; }
.wr-sheet-sizes, .wr-sheet-handoff { display: flex; gap: 6px; margin: 14px 0; }
.wr-sheet button { min-height: 44px; border: 1px solid #5A4C40; background: #2A211B; color: #F3EAD9; border-radius: 10px; padding: 10px 13px; font: inherit; cursor: pointer; }
.wr-sheet button[aria-pressed="true"], .wr-sheet .wr-sheet-primary { background: #F3EAD9; color: #2A211B; border-color: #F3EAD9; font-weight: 600; }
.wr-sheet button:disabled { opacity: .6; cursor: progress; }
.wr-sheet button:focus-visible, .wr-sheet input:focus-visible { outline: 2.5px solid #E8B04A; outline-offset: 2px; }
.wr-sheet-items { list-style: none; padding: 0; margin: 0 0 4px; display: grid; gap: 4px; font-size: 15px; }
.wr-sheet-items label { display: flex; gap: 10px; align-items: center; min-height: 44px; cursor: pointer; }
.wr-sheet-items input { width: 20px; height: 20px; accent-color: #E8B04A; }
.wr-sheet-status { min-height: 1.4em; font-size: 14px; margin: 10px 0 0; color: #F3EAD9; }
.wr-sheet .wr-sheet-close { margin-top: 10px; width: 100%; }
@media (max-width: 560px) { .wr-sheet-preview { height: 46dvh; } }
/* --- end #160 --- */
`;
