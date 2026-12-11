"use client";
import { useState, type ReactNode } from "react";
import { setPrivacyMode, setRailState } from "@/app/profile/actions";
import type { RailCounts } from "@/lib/navigation";
import type { RailState } from "@/lib/preferences";
import { callAction } from "@/lib/call-action";
import { PrivacyControlContext } from "@/lib/privacy-control";
import { useRefresh } from "@/lib/use-refresh";
import { BottomBar } from "@/components/chrome/bottom-bar";
import { CommandPalette } from "@/components/chrome/command-palette";
import type { PaletteDirectory } from "@/lib/command-palette";
import { SectionRail } from "@/components/chrome/sidebar";
import { PrivacyProvider } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   The shell: the bar, the navigation rail, and the page.

   SEPARATE FROM THE RAIL IT RENDERS, because they change for different reasons —
   this file owns where the three parts sit and who remembers the rail's state,
   `sidebar.tsx` owns what a rail looks like and what pressing one does. They were
   one file first and it exported both the app's whole layout and a nav component,
   which is two reasons for one file to change.

   ONE COLUMN, AND THE RAIL IS TAKEN OUT OF IT ON A WIDE SCREEN. The DOM order is
   the reading order a phone wants — bar, then this section's readings, then the
   page — and `sm:fixed` on the rail lifts it to the left edge on anything wider,
   with this element's own left padding reserving the width it now occupies.
   `--rail` is 0 when the route has no rail and 0 below `sm`, so the padding needs
   no condition and nine routes lay out exactly as they did before this existed.

   THE ALTERNATIVE WAS TWO COPIES OF THE RAIL, one per breakpoint, and it was
   written that way first. A grid could reorder them from a single copy, but a grid
   row is only as tall as its content — which silently breaks the app bar's
   `sticky top-0`, because a sticky element can only travel inside its own parent's
   box. Fixed positioning keeps one rail, one bar, and one scrolling column.
--------------------------------------------------------------------------- */

const EMPTY_DIRECTORY: PaletteDirectory = { accounts: [], sources: [] };

export function Frame({
  rail, privacy = false, counts, directory = EMPTY_DIRECTORY, owner, signedIn = false, bar, children,
}: {
  /**
   * The stored rail state, read from the profile on the SERVER.
   *
   * So the first paint is already the right width: no effect, no `matchMedia`, and
   * nothing to correct a frame later. `auto` means the reader has never pressed
   * the toggle, and the measured breakpoint in `globals.css` decides for them.
   */
  rail: RailState;
  /**
   * Privacy mode as the server last stored it, like the rail (khipu-private#369). It SEEDS client
   * state: the eye and the Settings switch change it from there (khipu-private#376).
   *
   * A FLAG ON THE FRAME, NOT A PROP THROUGH THE TREE: `data-privacy` here is what
   * `globals.css` masks every `<Money>` marker under, so no component between this
   * and an amount has to know. The provider is for the markers' tab stop and
   * accessible name, which only exist while there is a mask to reveal. Absent when off, so the page is
   * exactly what it was before the mode existed.
   */
  privacy?: boolean;
  /**
   * What the rail counts, from the same server read as the rest of the frame (#102):
   * never fetched here and never polled, so the number is as fresh as the render
   * that drew the page and costs the page nothing.
   */
  counts?: RailCounts;
  /** Accounts and Sources by name, for the command palette (#112). Empty when the frame did not load them. */
  directory?: PaletteDirectory;
  /** Whose avatar sits at the rail's foot, and whether there is a session to end. */
  owner?: string;
  signedIn?: boolean;
  /**
   * The app bar, as its own slot rather than as the first child.
   *
   * Because the rail goes BETWEEN it and the page on a phone and BESIDE both of
   * them on a wide screen, and one DOM order has to serve both.
   */
  bar: ReactNode;
  children: ReactNode;
}) {
  const [state, setState] = useState<RailState>(rail);
  const [privacyOn, setPrivacyOn] = useState(privacy);
  const refresh = useRefresh();

  /* PRESSING THE TOGGLE SPENDS `auto`, and that is the point of the third state:
     from then on the reader's answer holds at every width, and the breakpoint
     stops deciding for them.

     REVERTED IF THE WRITE FAILS, rather than left where it was put. The rail IS
     the preference on screen, so a rail that moved and a preference that did not
     is the app showing something it cannot defend — the same rule as any other
     figure here, applied to a frame. `callAction` classifies the two failures
     that are not the same thing: a real error, and a connection that dropped
     while the server got on with it. Only the first is a lie worth undoing.

     NOT AWAITED BEFORE THE MOVE, and never paired with `revalidatePath`. An
     action's reply carries the re-rendered RSC payload of the calling page, so
     revalidating would make the reader wait for the whole dashboard to recompute
     before a 240px width settled — the 1,318ms-to-63ms measurement in AGENTS.md,
     reached through a display toggle. */
  const toggle = () => {
    const before = state;
    const next: RailState = railIsOpen(state) ? "icon" : "open";
    setState(next);
    void callAction(() => setRailState(next)).then((r) => {
      if (r.kind === "failed") setState(before);
    });
  };

  /* THE EYE AND THE SETTINGS SWITCH BOTH CALL THIS (khipu-private#376). Flipped before the write,
     so the mask is there as the reader clicks, and reverted if the write FAILS — a
     mask that is off while the preference says on is the one wrong answer worth
     undoing, because the reader is about to share their screen on the strength of it.
     The revert applies only if nothing has moved it since: two quick clicks must not
     have the first one's failure undo the second.

     REFRESHED ON SUCCESS, not revalidated by the action: the server's copy of the
     profile feeds the next page's props, and `router.refresh()` keeps the scroll
     position and every open row, which a reload would not. */
  const setPrivacy = (next: boolean) => {
    const before = privacyOn;
    setPrivacyOn(next);
    void callAction(() => setPrivacyMode(next)).then((r) => {
      if (r.kind === "failed") setPrivacyOn((now) => (now === next ? before : now));
      else refresh();
    });
  };

  return (
    <CommandPalette directory={directory}>
    <PrivacyControlContext.Provider value={{ on: privacyOn, set: setPrivacy }}>
    <PrivacyProvider value={privacyOn}>
    <div data-rail={state} data-privacy={privacyOn ? "on" : undefined}
      className="flex min-h-screen w-full flex-col pb-[var(--bottom-bar-clear)] sm:pl-[var(--rail)]">
      {bar}
      {/* ON EVERY ROUTE, unconditionally, and the previous version's condition is why
          this is worth a comment. It rendered the rail only where the section had
          readings — two routes of eleven — so the frame appeared and vanished as the
          reader moved, the content column jumped 240px with it, and the home page had
          no navigation in it at all. A frame that is on two pages is not a frame. */}
      <SectionRail open={railIsOpen(state)} onToggle={toggle} counts={counts} owner={owner} signedIn={signedIn} />
      {children}
      {/* THE PHONE'S NAVIGATION (#110), and the rail's strip is gone below `sm` to make
          room for it. A sibling of the page rather than a child of the rail, because it
          is `fixed` to the viewport's foot and the page's padding above (`pb-[var(
          --bottom-bar-clear)]`) is what keeps the last row out from under it. */}
      <BottomBar counts={counts} />
    </div>
    </PrivacyProvider>
    </PrivacyControlContext.Provider>
    </CommandPalette>
  );
}

/**
 * Is the rail showing labels, as far as the CLIENT can tell?
 *
 * `auto` reads as open here and the stylesheet may disagree — below the
 * breakpoint it collapses an `auto` rail without telling React. That is
 * deliberate: what this answers is which way the toggle should point and what it
 * should say, and a reader pressing "collapse" on a rail that is already icons
 * because of their viewport still means "collapse it, and keep it collapsed".
 * Nothing about the rendered WIDTH is decided here; CSS owns that.
 */
const railIsOpen = (state: RailState) => state !== "icon";
