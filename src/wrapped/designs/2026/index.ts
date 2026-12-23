import type { WrappedDesign } from "@/wrapped/types";
import { STAGE } from "./surfaces";
import { intro } from "./cards/intro";
import { money } from "./cards/money";
/* --- #154 --- */
import { categories } from "./cards/categories";
import { months } from "./cards/months";
/* --- end #154 --- */
/* --- #157 --- */
import { travel } from "./cards/travel";
/* --- end #157 --- */
/* --- #156 --- */
import { portfolio } from "./cards/portfolio";
/* --- end #156 --- */
/* --- #158 --- */
import { personality } from "./cards/personality";
/* --- end #158 --- */
/* --- #155 --- */
import { merchant } from "./cards/merchant";
import { subscriptions } from "./cards/subscriptions";
/* --- end #155 --- */
/* --- #160 --- */
import { summary } from "./cards/summary";
import { share } from "./share";
/* --- end #160 --- */
import { css } from "./style";

/* ---------------------------------------------------------------------------
   The 2026 design: the cords, the earth-dye surfaces, the cards in story order.

   A CARD TICKET ADDS ONE FILE UNDER `cards/` AND ONE LINE BELOW. Its builder
   reads `facts.<its section>`, returns null when that section is absent (a
   snapshot wrapped before the card existed), and draws with the kit in
   `cords.tsx` on a surface from `surfaces.ts`. The order here is the order the
   story plays (proposal § 4); the summary card (#160) closes it.
--------------------------------------------------------------------------- */

export const design2026: WrappedDesign = {
  version: "2026",
  css,
  stage: STAGE,
  cards: [
    intro,
    money,
    /* --- #154 --- */ categories, /* --- end #154 --- */
    /* --- #155 --- */ merchant, /* --- end #155 --- */
    /* --- #157 --- */
    travel,
    /* --- end #157 --- */
    /* --- #154 --- */ months, /* --- end #154 --- */
    /* --- #155 --- */ subscriptions, /* --- end #155 --- */
    /* --- #156 --- */
    portfolio,
    /* --- end #156 --- */
    /* --- #158 --- second to last: the summary (#160) closes the story after it */
    personality,
    /* --- end #158 --- */
    /* --- #160 --- last: it closes the story */
    summary,
    /* --- end #160 --- */
  ],
  /* --- #160 --- */
  share,
  /* --- end #160 --- */
};
