"use client";
import { createContext, useContext, useEffect, useState } from "react";

const KEY = "khipu-theme";

/**
 * Theme toggle.
 *
 * The server has already applied the class from a cookie, so this hook does not
 * choose the initial theme — it syncs to whatever the DOM already says on
 * mount. That keeps the server and first client render identical, so there is
 * no hydration mismatch and no flash of the wrong theme.
 *
 * The choice is written to BOTH a cookie and localStorage: the cookie is what
 * the server reads on the next request, and localStorage is the fallback for
 * anything that reads it client-side.
 */
export function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const fromDom = document.documentElement.classList.contains("dark");
    const stored = (() => {
      try { return localStorage.getItem(KEY); } catch { return null; }
    })();
    // No cookie yet on a first visit — fall back to the OS preference rather
    // than silently forcing light.
    const initial = stored ?? (fromDom ? "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    setTheme(initial === "dark" ? "dark" : "light");
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    document.documentElement.classList.toggle("dark", theme === "dark");
    try { localStorage.setItem(KEY, theme); } catch { /* private mode */ }
    // Lax and a year: this is a display preference, not a credential.
    document.cookie = `${KEY}=${theme}; path=/; max-age=31536000; samesite=lax`;
  }, [theme, ready]);

  return { theme, ready, toggle: () => setTheme((t) => (t === "dark" ? "light" : "dark")) };
}

export type ThemeControl = { theme: "light" | "dark"; toggle: () => void };

/**
 * One theme for the frame, read by whichever account menu is on screen (ADR-0048).
 *
 * `useTheme` holds the choice in state, and there are two menus: the rail's and the
 * phone header's. Each calling the hook would be two copies of one setting, so a tablet
 * turned on its side could show a menu that disagreed with the page. `Frame` calls it
 * once, round the two bars and never round the page: see `ChromeState` there.
 */
export const ThemeContext = createContext<ThemeControl>({ theme: "light", toggle: () => {} });

export const useThemeControl = () => useContext(ThemeContext);
