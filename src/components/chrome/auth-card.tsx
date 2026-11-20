import type { ReactNode } from "react";
import { Wordmark } from "@/components/ui/wordmark";

/* ---------------------------------------------------------------------------
   The centred card the front door is drawn on: /login, /signup and the
   "check your inbox" page. khipu-private#306.

   OUTSIDE THE DASHBOARD FRAME, so there is no rail and no app bar — a visitor
   with no session has nothing to navigate to. It is built from the same tokens as
   a hero card (`bg-card`, `border-border`, `rounded-xl`) and the page background,
   so light and dark both come from the variables and neither needs a second
   asset. The logo is the real `Wordmark`, not a copy, for the reason that
   component gives.

   ONE SHELL FOR ALL THREE SCREENS, because a waiting page that looked like a
   different product from the form it follows would read as a redirect to
   somewhere else.
--------------------------------------------------------------------------- */

export function AuthCard({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 py-10">
      <Wordmark className="text-[28px]" />
      <div
        data-slot="auth-card"
        className="w-full max-w-[26rem] rounded-xl border border-border bg-card px-5 py-6 sm:px-7 sm:py-7"
      >
        {children}
      </div>
      {footer && <div className="w-full max-w-[26rem] text-center text-[12.5px] text-muted-foreground">{footer}</div>}
    </main>
  );
}
