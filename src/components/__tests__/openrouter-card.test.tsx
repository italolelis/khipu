import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenRouterCard, OpenRouterKeyForm } from "@/components/settings/OpenRouterCard";
import type { ConnectionView } from "@/components/settings/SourceCard";

/* ---------------------------------------------------------------------------
   A CONNECTED CARD COULD NOT TAKE A NEW KEY. The key field was drawn only while
   the card read "not connected", so once a key was saved it could be neither
   rotated nor corrected — and the Operation behind it had always accepted a
   second key. The gap was the markup, so the markup is what is asserted.

   THE FORM IS ITS OWN COMPONENT so both of its states can be rendered here.
   Whether "Replace key" is open is a `useState` in the card, and a server
   render only ever sees its initial value; `OpenRouterKeyForm` takes the mode
   as a prop, which is the state the toggle would have produced.
--------------------------------------------------------------------------- */

const CONNECTED: ConnectionView = {
  fingerprint: "sk-or-…a1b2", status: "connected", statusDetail: "stub key · $1.50 used",
  lastTestedAt: 1, lastSyncedAt: null,
};

const card = (connection: ConnectionView) => renderToStaticMarkup(
  <OpenRouterCard connection={connection} categoriseModels="a/b" adviseModels="c/d"
    spend={{ calls: 0, totalUsd: 0 }} />,
);

const passwordInputs = (html: string) => html.match(/<input[^>]*type="password"[^>]*>/g) ?? [];

test("a card with no key asks for one", () => {
  const html = card(null);
  assert.equal(passwordInputs(html).length, 1);
  assert.match(html, /Connect &amp; verify/);
  assert.doesNotMatch(html, /Replace key/);
});

test("a connected card offers to replace its key, and keeps the field folded until asked", () => {
  const html = card(CONNECTED);
  // A real button, not text: anything may sit between the tag and the label (the icon).
  assert.match(html, /<button[^>]*type="button"[^>]*>(?:(?!<\/button>).)*Replace key<\/button>/s);
  assert.equal(passwordInputs(html).length, 0, "the key field is open before anyone asked to replace it");
  assert.match(html, /sk-or-…a1b2/, "the current key's fingerprint is still shown");
});

test("the replace form says the current key survives a refused one, and can be cancelled", () => {
  const html = renderToStaticMarkup(
    <OpenRouterKeyForm mode="replace" pending={false} onSubmit={() => {}} onCancel={() => {}} />,
  );
  assert.equal(passwordInputs(html).length, 1);
  assert.match(html, /Replace &amp; verify/);
  assert.match(html, /current key stays/i);
  assert.match(html, /<button[^>]*>Cancel<\/button>/);
});
