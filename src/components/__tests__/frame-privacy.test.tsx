import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { all, attr, element, mockNavigation, render } from "@/views/__tests__/render";

/* ---------------------------------------------------------------------------
   Privacy mode's switch is a flag on the frame (khipu-private#369).

   NOT A PROP THROUGH THE TREE. Three hundred amounts sit inside tables inside
   dialogs inside views; threading a boolean to each is how the next amount
   forgets it. The layout reads the preference and hands it to `Frame`, which
   puts `data-privacy` on its root — the stylesheet does the blurring — and
   provides it to the markers, which need it only for their tab stop.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("@/app/profile/actions", {
  [EXPORTS_KEY]: { setRailState: async () => ({ ok: true, message: "" }), setPrivacyMode: async () => ({ ok: true }) },
} as unknown as Parameters<typeof mock.module>[1]);
mockNavigation("/");
const { Frame } = await import("@/components/chrome/frame");
const { Money } = await import("@/components/ui/money");

const draw = (privacy: boolean) => render(
  <Frame rail="auto" privacy={privacy} bar={<header>bar</header>}>
    <main><Money n={1200} currency="EUR" /></main>
  </Frame>,
);
const root = (html: string) => element(html, "data-rail=") ?? "";

test("PRIVACY ON: the frame carries the flag, and the amounts under it can be focused to reveal", () => {
  const html = draw(true);
  assert.equal(attr(root(html), "data-privacy"), "on");
  assert.equal(attr(all(html, "money")[0]!, "tabindex"), "0");
});

test("PRIVACY OFF: no flag and no tab stop — the page is what it was before the mode existed", () => {
  const html = draw(false);
  assert.equal(attr(root(html), "data-privacy"), null);
  assert.equal(attr(all(html, "money")[0]!, "tabindex"), null);
});
