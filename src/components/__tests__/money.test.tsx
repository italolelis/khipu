import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, has, render, text } from "@/views/__tests__/render";
import { money, signed } from "@/lib/format";
import { Money, PrivacyProvider, WithAmounts } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   `<Money>` and `WithAmounts`, the two ways an amount reaches the screen (khipu-private#369).

   THE MIGRATION MUST CHANGE NO FIGURE. Sixty-odd files swap `money(x, c)` for
   `<Money n={x} currency={c} />`, and the only thing allowed to change is the
   element the figure sits in. So each case is asserted twice: against a typed
   literal, which is what the reader saw before, and against the formatter it
   replaces, which is what the call site printed before.

   AND THE MARKER IS THE CONTRACT. The privacy checks find amounts by pattern
   and forgive the ones inside `[data-slot="money"]`; the stylesheet masks exactly
   those. A marker that went missing, or was hidden from a screen reader, or
   was focusable with privacy off, breaks a promise the spec makes.
--------------------------------------------------------------------------- */

const on = (node: React.ReactNode) => render(<PrivacyProvider value>{node}</PrivacyProvider>);

test("<Money> PRINTS WHAT `money()` PRINTED, for the same input", () => {
  const cases: Array<[React.ReactElement, string, string]> = [
    [<Money key="a" n={1234.5} currency="EUR" />, "€1,235", money(1234.5, "EUR")],
    [<Money key="b" n={1234.5} currency="USD" decimals />, "$1,234.50", money(1234.5, "USD", { decimals: true })],
    [<Money key="c" n={-80} currency="GBP" />, "-£80", money(-80, "GBP")],
    [<Money key="d" n={1234} currency="CHF" />, "CHF\u00a01,234", money(1234, "CHF")],
    // No currency is EUR, as `money()` defaults it — so `money(x)` swaps for `<Money n={x} />`.
    [<Money key="e" n={5} />, "€5", money(5)],
  ];
  for (const [el, literal, before] of cases) {
    /* Tags stripped and nothing else: `text()` folds the no-break space Intl puts
       after "CHF" into a plain one, and that space is part of what is printed. */
    const shown = render(el).replace(/<[^>]+>/g, "");
    assert.equal(shown, literal);
    assert.equal(shown, before);
  }
});

test("<Money signed> PRINTS WHAT `signed()` PRINTED, sign inside the marker", () => {
  assert.equal(text(render(<Money n={-1200} currency="EUR" signed />)), "−€1,200");
  assert.equal(text(render(<Money n={-1200} currency="EUR" signed />)), signed(-1200, "EUR"));
  assert.equal(text(render(<Money n={40.5} currency="EUR" signed decimals />)), "+€40.50");
  assert.equal(text(render(<Money n={40.5} currency="EUR" signed decimals />)), signed(40.5, "EUR", { decimals: true }));
  const [marker] = all(render(<Money n={-1200} currency="EUR" signed />), "money");
  assert.equal(text(marker ?? ""), "−€1,200", "the sign is part of the figure, so it is masked with it");
});

test("ONE MARKER, IN THE ACCESSIBILITY TREE, focusable only while privacy is on", () => {
  const off = render(<Money n={10} currency="EUR" />);
  const masked = on(<Money n={10} currency="EUR" />);
  for (const html of [off, masked]) {
    assert.equal(all(html, "money").length, 1);
    /* STORY 18: privacy mode is about what is on a shared screen, not what the
       reader's own screen reader says to them. */
    assert.ok(!has(all(html, "money")[0]!, "aria-hidden"), "the figure must stay in the accessibility tree");
  }
  /* A TAB STOP PER FIGURE IS THE PRICE OF A KEYBOARD PEEK, and only worth paying
     while there is something to peek at. With privacy off the page has exactly
     the tab order it had before. */
  assert.equal(attr(all(off, "money")[0]!, "tabindex"), null);
  assert.equal(attr(all(off, "money")[0]!, "aria-label"), null);
  assert.equal(attr(all(masked, "money")[0]!, "tabindex"), "0");
  assert.equal(attr(all(masked, "money")[0]!, "aria-label"), "€10");
});

test("WithAmounts LEAVES THE SENTENCE AS IT WAS and marks each amount", () => {
  const sentence = "Move EUR 50,000 of idle cash and save €570 a year";
  const html = on(<WithAmounts text={sentence} />);
  assert.equal(text(html), sentence);
  assert.deepEqual(all(html, "money").map(text), ["EUR 50,000", "€570"]);
  assert.ok(all(html, "money").every((m) => attr(m, "tabindex") === "0"));
});

test("WithAmounts COMPOSES WITH WithDates: a date in the same sentence still goes through <time>", () => {
  const html = render(<WithAmounts text="decide by 2026-10-29 or pay €40 more" />);
  assert.match(html, /<time dateTime="2026-10-29"/);
  assert.deepEqual(all(html, "money").map(text), ["€40"]);
  assert.equal(text(html), "decide by 2026-10-29 or pay €40 more");
});

test("WithAmounts VERBATIM marks the amount and leaves somebody else's date as they wrote it", () => {
  /* A bank's own description (`data-verbatim` in the transactions table): its
     amount still has to blur, but its date is the bank's spelling, and rewriting
     it into the reader's format would be editing somebody else's free text. */
  const bank = "Card transaction of 58.00 EUR on 2026-10-29";
  const html = on(<WithAmounts text={bank} verbatim />);
  assert.doesNotMatch(html, /<time/);
  assert.deepEqual(all(html, "money").map(text), ["58.00 EUR"]);
  assert.equal(text(html), bank);
});

test("WithAmounts ON A SENTENCE WITH NO AMOUNT marks nothing", () => {
  const html = render(<WithAmounts text="Cash earning nothing, 25% of income" />);
  assert.equal(all(html, "money").length, 0);
  assert.equal(text(html), "Cash earning nothing, 25% of income");
});
