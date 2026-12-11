import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { faceClasses } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Khipu",
  description: "Your wealth, recorded and read back to you.",
  robots: { index: false, follow: false },
};

/**
 * `cover`, SO THE BOTTOM BAR CAN SEE THE HOME INDICATOR (#110).
 *
 * Without it `env(safe-area-inset-bottom)` is always 0, and the phone's bottom bar
 * is padded for an inset the browser has been told not to report: the bar's labels
 * sit under the home indicator on an installed app. It changes nothing on a
 * desktop or in an ordinary tab, where every inset is already 0.
 */
export const viewport: Viewport = { viewportFit: "cover" };

/**
 * Theme is resolved on the SERVER, from a cookie.
 *
 * The usual trick is an inline script that reads localStorage and sets a class
 * before first paint. It works, but React 19 warns on any script rendered
 * inside a component — scripts never execute on a client render, so the tag
 * silently does nothing after hydration and React says so. next/script with
 * `beforeInteractive` did not silence it either.
 *
 * A cookie removes the whole problem. The class is in the server-rendered HTML,
 * so there is no flash, no inline script, and nothing to hydrate around. The
 * cost is one cookie written by the theme toggle.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("khipu-theme")?.value;
  return (
    <html lang="en" className={theme === "dark" ? `dark ${faceClasses}` : faceClasses} suppressHydrationWarning>
      {/* `suppressHydrationWarning` on BOTH, and only on these two.
       *
       * Browser extensions write to <html> and <body> before React hydrates —
       * password managers, translators, and Arc among them — and React then
       * reports a mismatch for an attribute this app never rendered. The one
       * seen in the wild here was `style="isolation: isolate"` appearing on
       * the body: nothing in this file sets a style attribute at all, and the
       * console-error smoke test passes in a clean browser.
       *
       * React applies this ONE LEVEL DEEP, to the element's own attributes and
       * not to its children, which is what makes it safe to use here and
       * nowhere else. Body's className is a constant, so there is no real
       * mismatch it could be hiding — whereas a genuine hydration bug inside
       * the app still reports normally. */}
      <body className="antialiased" suppressHydrationWarning>{children}</body>
    </html>
  );
}
