"use client";

import { useEffect } from "react";
import "./globals.css";

/* ---------------------------------------------------------------------------
   The last boundary. The root layout itself threw.

   THIS ONE REPLACES THE ROOT LAYOUT, so it has to render its own `<html>` and
   `<body>` — nothing above it survived to provide them. That is also why it
   shares nothing with the other two error screens: `Failure`, `Button` and the
   icon set are all imports, and importing them here would mean a module graph
   failure could take out the page whose job is to survive a module graph
   failure. The styling below is inline for the same reason. Ugly, and correct.

   WHAT ACTUALLY REACHES IT is narrow: `app/layout.tsx` reads one cookie and
   renders two elements, so in practice this fires on a build or bundle problem
   rather than anything about the reader's data. It exists because the
   alternative — Next's own unstyled fallback, with no reference to the log — is
   the screen someone would be looking at during exactly the worst incident.

   NO THEME. The root layout is what reads the theme cookie and it is the thing
   that failed, so this cannot know whether the reader is in dark mode.
   `color-scheme: light dark` hands the choice to the browser, which is the only
   party here that still knows the answer.
--------------------------------------------------------------------------- */

export default function GlobalError({
  error, reset,
}: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);

  return (
    <html lang="en" style={{ colorScheme: "light dark" }}>
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif" }}>
        <div style={{
          display: "flex", minHeight: "100dvh", alignItems: "center",
          justifyContent: "center", padding: "2rem 1.25rem",
        }}>
          <div style={{ maxWidth: "34rem", lineHeight: 1.6 }}>
            <h1 style={{ fontSize: "1.2rem", fontWeight: 500, margin: "0 0 0.75rem" }}>
              Khipu could not start.
            </h1>
            <p style={{ margin: "0 0 0.75rem", fontSize: "0.85rem", opacity: 0.75 }}>
              This is a failure in the application shell rather than in your data. Nothing was
              written — the database is untouched by a render that never happened.
            </p>
            <p style={{ margin: "0 0 1.25rem", fontSize: "0.85rem", opacity: 0.75 }}>
              If it persists, the server log holds the full error
              {error.digest ? <> beside the reference <code>{error.digest}</code></> : null}.
              A rebuild — <code>npm run build</code> — clears the usual cause.
            </p>
            <button
              onClick={reset}
              style={{
                font: "inherit", fontSize: "0.85rem", padding: "0.45rem 1rem",
                borderRadius: "0.375rem", border: "1px solid currentColor",
                background: "transparent", color: "inherit", cursor: "pointer",
              }}
            >
              Try again
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
