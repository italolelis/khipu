import { Button } from "@/components/ui/button";
import { TONE_TEXT } from "@/components/ui/tone";
import { reauthUrl } from "@/lib/auth/recent-sign-in";

/* ---------------------------------------------------------------------------
   What a change on the account page answered, in one line under the control.

   ONE COMPONENT, BECAUSE THE SAME LINE WAS WRITTEN FOUR TIMES — Profile, sign-in
   methods, the second step and the tokens card each held a `{ ok, text }` and drew
   its own `<p role="status">`, and review counted the copies. It is here now that
   the line grew a part: a refusal whose remedy is to sign in again (khipu-private#327) carries
   the link that does it, so the reader is not told what to do and left to find
   where. The server says only THAT it is that kind of refusal; the link is built
   here, from the one function that builds it, so there is one producer of it.
--------------------------------------------------------------------------- */

export type Said = { ok: boolean; text: string; reauth?: boolean } | null;

/** A result from an account action, as a line to show. */
export const said = (r: { ok: boolean; message: string; reauth?: boolean }): Said =>
  ({ ok: r.ok, text: r.message, ...(r.reauth ? { reauth: true } : {}) });

export function SaidLine({ say }: { say: Said }) {
  if (!say) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2">
      <p className={`text-[12px] ${say.ok ? TONE_TEXT.pos : TONE_TEXT.neg}`}>{say.text}</p>
      {/* A plain anchor: signing in again is a full-page trip to the sign-in screen and back. */}
      {say.reauth && (
        <Button size="sm" variant="secondary" asChild>
          <a href={reauthUrl()}>Sign in again</a>
        </Button>
      )}
    </div>
  );
}
