import { currentScope } from "@/lib/auth/current";
import { OperationNotFound, sessionContext } from "@/services/operation";
import { getWrappedShare } from "@/services/wrapped";
import { isShareSize, shareImage } from "./image";

/* ---------------------------------------------------------------------------
   /insights/wrapped/{year}/share?card=<card>&size=story|square&on=<path>,<path>:
   one shareable card's image of the reader's wrapped year, as a PNG (#160,
   proposal § 11). `card` is money, portfolio, personality or summary, and absent
   means the summary, which is the one image every card shared before each had its own.

   A ROUTE HANDLER, BECAUSE AN IMAGE IS NOT A PAGE. The story's sheet loads it as
   the preview and fetches it again to hand the bytes to the device's share sheet,
   the clipboard or a download. It is behind the sign-in like the story beside it
   (the proxy lets only named public paths through), and it is never a public
   link: the image leaves only through the reader's own device.

   UI-ONLY (`getWrappedShare` is on `UI_ONLY` in `operation-parity.test.ts`): an
   agent has no share sheet, and every value the image can carry is already in
   `GET /wrapped/{year}`.

   `on` names allow-list paths; anything else in it is ignored by the Service.
   A year not wrapped, not open, another reader's, or not a year at all is a 404,
   and so is a card with no image of its own: the Service decides which cards
   share, so this file names none of them.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ year: string }> }) {
  const { year: raw } = await params;
  if (!/^\d{4}$/.test(raw)) return notFound();
  const query = new URL(request.url).searchParams;
  const size = query.get("size") ?? "story";
  if (!isShareSize(size)) return new Response("size is story or square", { status: 400, headers: { "cache-control": "no-store" } });
  const card = query.get("card") ?? "summary";
  const on = (query.get("on") ?? "").split(",").filter(Boolean);

  const ctx = sessionContext(await currentScope());
  try {
    const share = await getWrappedShare(ctx, { year: Number(raw), card, on });
    return (await shareImage(share, size)) ?? notFound();
  } catch (e) {
    if (e instanceof OperationNotFound) return notFound();
    throw e;
  }
}
