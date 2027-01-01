"use client";

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, Search } from "lucide-react";
import {
  directoryEntries, paletteResults, placeEntries, type PaletteDirectory, type PaletteEntry,
} from "@/lib/command-palette";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The command palette (#112): ⌘K or Ctrl+K from anywhere, or the Search box at the
   head of the rail. Go to any place and tab, jump to an account's rows or to Sources, or hand
   the text to Transactions' own search.

   WHAT IT OFFERS IS `lib/command-palette.ts`, and this file only draws it and moves
   through it. The entries come from the navigation table and the frame's directory,
   so the palette cannot list a place the rail has dropped.

   IT WAS LEFT OUT OF THE REDESIGN ON PURPOSE (ADR-0038: no search box that does
   nothing), and the rail draws its trigger now because every row in it goes somewhere.

   THE INPUT KEEPS FOCUS THROUGHOUT. The list is a `listbox` pointed at by
   `aria-activedescendant`, the combobox pattern, so arrow keys move the highlight
   and a screen reader announces it while typing carries on. A row is pressed with
   the mouse but never focused, which is why `onMouseDown` prevents the default.

   ON A PHONE THE SAME DIALOG FILLS THE TOP OF THE SCREEN, opened from the header's
   magnifier. The keyboard on screen is the input; nothing else changes.
--------------------------------------------------------------------------- */

const OpenPalette = createContext<() => void>(() => {});


export function CommandPalette({ directory, children }: { directory: PaletteDirectory; children: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      /* ⌘K on a Mac and Ctrl+K elsewhere, and either on both: a reader on Linux with
         a Mac keyboard layout should not have to know which one we guessed. */
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const show = useCallback(() => setOpen(true), []);
  return (
    <OpenPalette.Provider value={show}>
      {children}
      {open && <PaletteDialog directory={directory} onClose={() => setOpen(false)} />}
    </OpenPalette.Provider>
  );
}

function PaletteDialog({ directory, onClose }: { directory: PaletteDirectory; onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const entries = useMemo(() => [...placeEntries(), ...directoryEntries(directory)], [directory]);
  const results = useMemo(() => paletteResults(entries, query), [entries, query]);
  const current = results[Math.min(active, results.length - 1)];

  /* FOCUS GOES BACK WHERE IT WAS when the palette closes without going anywhere, so
     Escape returns a keyboard reader to the control they left. */
  const returnTo = useRef<Element | null>(null);
  useEffect(() => {
    returnTo.current = document.activeElement;
    return () => { if (returnTo.current instanceof HTMLElement) returnTo.current.focus(); };
  }, []);

  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const go = (entry: PaletteEntry) => {
    returnTo.current = null;
    onClose();
    router.push(entry.href);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const n = results.length;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (Math.min(i, n - 1) + 1) % n); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (Math.min(i, n - 1) - 1 + n) % n); }
    else if (e.key === "Enter") { e.preventDefault(); if (current) go(current); }
    else if (e.key === "Escape") { e.preventDefault(); onClose(); }
    /* Tab would leave a modal for the page under it. */
    else if (e.key === "Tab") e.preventDefault();
  };

  return (
    <div data-slot="command-palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh] max-sm:p-0"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Go to or search"
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl max-sm:max-h-[85vh] max-sm:rounded-t-none max-sm:border-x-0 max-sm:border-t-0">
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input autoFocus value={query} onKeyDown={onKey}
            onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list"
            aria-activedescendant={current ? optionId(current) : undefined}
            aria-label="Go to a page or account, or search transactions"
            placeholder="Go to a page or account, or search transactions"
            className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
          <kbd className="rounded border border-border px-1.5 py-0.5 font-sans text-sm text-muted-foreground max-sm:hidden">
            Esc
          </kbd>
        </div>
        <ul id="palette-list" role="listbox" aria-label="Results"
          className="max-h-[min(60vh,440px)] overflow-y-auto p-1.5 max-sm:max-h-none">
          {results.map((entry, i) => (
            <PaletteRow key={entry.id} entry={entry} heading={i === 0 || results[i - 1]!.group !== entry.group}
              selected={entry === current} onHover={() => setActive(i)} onPick={() => go(entry)} />
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The platform never changes under a page, so there is nothing to subscribe to. */
const noSubscribe = () => () => {};

const optionId = (e: PaletteEntry) => `palette-${e.id.replace(/[^\w-]/g, "_")}`;

function PaletteRow({ entry, heading, selected, onHover, onPick }: {
  entry: PaletteEntry; heading: boolean; selected: boolean; onHover: () => void; onPick: () => void;
}) {
  return (
    <>
      {heading && entry.group !== "Search" && (
        <li role="presentation" className="px-3 pt-3 pb-1 text-sm text-muted-foreground">
          {entry.group}
        </li>
      )}
      <li id={optionId(entry)} role="option" aria-selected={selected}
        onMouseMove={onHover} onMouseDown={(e) => e.preventDefault()} onClick={onPick}
        className={cn(
          "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-base",
          selected && "bg-accent text-accent-foreground",
          entry.group === "Search" && "mt-1",
        )}>
        {entry.group === "Search" && <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 truncate">{entry.label}</span>
        {entry.context && <span className="shrink-0 text-muted-foreground">{entry.context}</span>}
        {selected && <CornerDownLeft className="ml-auto size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
      </li>
    </>
  );
}

/**
 * The way in for a reader who does not know the shortcut, and the only one on a phone:
 * a box at the head of the rail, a magnifier in the phone's header.
 */
export function PaletteTrigger({ placement }: { placement: "rail" | "bar" }) {
  const open = useContext(OpenPalette);
  /* THE SHORTCUT IS NAMED ONLY ONCE THE PLATFORM IS KNOWN. The server cannot know it,
     and guessing ⌘ would print a key a Windows reader does not have. */
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.platform), () => null);
  if (placement === "bar") {
    return (
      <button type="button" onClick={open} data-slot="palette-trigger" aria-label="Go to or search"
        className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
        <Search className="size-5" aria-hidden />
      </button>
    );
  }
  return (
    <button type="button" onClick={open} data-slot="palette-trigger" aria-label="Go to or search" aria-keyshortcuts="Meta+K Control+K"
      className="rail-search flex min-h-10 shrink-0 items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 text-base text-muted-foreground hover:text-foreground">
      <Search className="rail-icon size-4" aria-hidden />
      <span className="rail-label">Search</span>
      {mac !== null && <kbd className="rail-label font-sans text-sm">{mac ? "⌘K" : "Ctrl K"}</kbd>}
    </button>
  );
}
