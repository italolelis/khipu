import type { DesignVersion } from "@/lib/wrapped/designs";
import { isShareCard, SHARE_CARDS, shareInputs, shareItemsFor, type ShareCard } from "@/lib/wrapped/share";
import type { ShareItem } from "@/components/wrapped/ShareSheet";
import type { WrappedSnapshot } from "@/services/wrapped";
import type { ShareDesign, WrappedCard } from "@/wrapped/types";
import { share as share2026 } from "./2026";

/* ---------------------------------------------------------------------------
   How each design's stories are shared, by the design version a snapshot stores.

   BESIDE THE DESIGNS, NOT IN THEM (ADR-0042, amended). A design's folder is pinned
   because a story must look as it did on the day it was wrapped. A share image is
   drawn on request and kept nowhere, so it is app code like the player: it can learn
   to draw a card's own image without moving anyone's story. A design with no entry
   here offers no Share.
--------------------------------------------------------------------------- */

export const SHARES: Partial<Record<DesignVersion, ShareDesign>> = { "2026": share2026 };

/** How a snapshot of design `version` is shared, or null when it is not. */
export function shareFor(version: string): ShareDesign | null {
  return (SHARES as Record<string, ShareDesign>)[version] ?? null;
}

/**
 * Each shareable card's sheet items, by card id, or undefined when the design is not
 * shared. A card offers what this year HAS for it: an item whose figure is withheld,
 * or whose card is absent, would tick nothing onto the image, so it is not listed. A
 * card with no item and no animal has nothing to draw, so it offers no Share at all.
 */
export function shareCardsFor(snapshot: WrappedSnapshot, cards: readonly WrappedCard[]) {
  const drawing = shareFor(snapshot.designVersion);
  if (!drawing) return undefined;
  const entries = cards.filter((c) => c.shareable && isShareCard(c.id)).flatMap((c) => {
    const card = c.id as ShareCard;
    const all = shareItemsFor(card);
    const has = shareInputs(snapshot, card, all.map((s) => s.fact)).facts;
    const items = Object.entries(drawing.items).flatMap(([fact, label]) => {
      const item = all.find((s) => s.fact === fact);
      /* An empty list (no month with data) draws nothing, so it is not offered either. */
      const v = has[fact];
      return item && v !== undefined && !(Array.isArray(v) && v.length === 0) ? [{ fact, label, ticked: item.ticked }] : [];
    });
    const framed = SHARE_CARDS[card].frame && has["personality.result.kind"] !== undefined;
    return items.length || framed ? [[card, items] as const] : [];
  });
  return { year: snapshot.year, cards: Object.fromEntries(entries) as Partial<Record<ShareCard, ShareItem[]>> };
}
