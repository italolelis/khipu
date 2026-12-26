import assert from "node:assert/strict";
import { mock, type TestContext } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { amountPattern } from "@/lib/format";
import { isPrivacyExemptReason } from "@/lib/privacy-exempt";
import { PrivacyProvider } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   Rendering a view to markup, without a browser and without a build.

   MOST OF WHAT THE BROWSER SUITE ASSERTED IS A CLAIM ABOUT MARKUP. Exactly one
   `h1`; the hero first; no figure rendered as a bare "€0" where a reason was
   meant; a withheld figure carrying its reason; an empty section saying so.
   None of that needs a viewport, and Playwright was paying for a production
   build, a server and a real Chromium to check it — eleven minutes a run
   against twenty-four milliseconds here.

   THE SEAM WAS ALREADY THERE. A page is an async server component that loads
   data; a view is a client component taking plain props. So a view renders from
   a fixture with no database, no `Scope` and no clock — and the empty case
   stops being a database state nobody can arrange and becomes an argument.

   THAT IS THE OTHER HALF OF THE WIN. The tests this replaces failed on CI
   because they assumed rows existed and CI builds an empty database on purpose.
   Roughly ten of them were about to be given skip guards, which is coverage
   traded for green. Choosing the props instead means both cases are asserted.

   WHAT THIS CANNOT DO, and the boundary is worth stating because a test that
   drifts across it should move rather than be weakened: this is server-rendered
   HTML, not a laid-out page. It cannot say a figure landed at y=102, that a
   rail collapsed at a measured width, or that a page is 2.8 screens long. Those
   stay in Playwright, and they are most of what is left there.
--------------------------------------------------------------------------- */

/**
 * `next/navigation` throws outside a mounted app router.
 *
 * `useRefresh` calls `useRouter`, so every view that can mutate anything — which
 * is most of them — dies on import with "invariant expected app router to be
 * mounted". Three stubs are enough: nothing asserted here depends on a
 * navigation happening, only on what was rendered before one could.
 *
 * MOCKED ONCE, HERE. Per-file mocking would mean every new render test
 * rediscovers this, and the one that forgets fails with a stack trace pointing
 * into React rather than at the omission.
 */
let query = new URLSearchParams();

/**
 * Which reading the next render is of — `atReading("view=vesting")`.
 *
 * PORTFOLIO AND EQUITY PUT THEIR READING IN THE QUERY STRING, and each reading
 * is its own surface: its own tiles, its own empty state, its own `h1`. The
 * browser suite reached them by navigating to `?view=…`, so on CI they were
 * seven empty pages and locally seven pages of one person's data. Setting the
 * search params instead makes a reading a parameter of the fixture, and the
 * stubs read this through a closure so it can change between renders without
 * re-mocking the module.
 */
export function atReading(search: string): void {
  query = new URLSearchParams(search);
}

export function mockNavigation(pathname = "/", search = "") {
  query = new URLSearchParams(search);
  mock.module("next/navigation", {
    /* THE KEY IS CHOSEN FROM THE RUNTIME, AND IT HAS TO BE. Node renamed this
       option from `namedExports` to `exports` in 23, and passing the new name to
       22 is neither an error nor a warning — it is IGNORED, so the mock installs
       with no named exports and every view dies on import with "does not provide
       an export named 'useRouter'". Nine files, green on a laptop running 26 and
       red on runners running 22.

       PINNING CI TO 26 WAS THE FIRST FIX AND THE RUNNERS REFUSED IT.
       `setup-node` fetches an arm64 Node 26 onto the Pi in 33 seconds and then
       `npm ci` never starts: no output, no step conclusion, job dead — an
       unrunnable binary on that image. It works on the x64 replicas, which is how
       the browser job went green on 26 while the check job died. The skew is a
       fact about the machines, so the helper is where it gets absorbed.

       THE CAST IS BECAUSE THE TYPES LAG THE RUNTIME: `@types/node` declares only
       `namedExports`, so the newer call does not typecheck. */
    ...({ [Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports"]: {
      useRouter: () => ({
        push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {},
      }),
      useSearchParams: () => query,
      usePathname: () => pathname,
      notFound: () => { throw new Error("notFound() called during render"); },
      redirect: (to: string) => { throw new Error(`redirect(${to}) called during render`); },
    } } as Parameters<typeof mock.module>[1]),
  });
}

/**
 * Whether `render` draws with privacy mode on — set only by `privacyContract`,
 * for the duration of its own draw, so every other render is the default.
 */
let privacyOn = false;

/** The view, as the browser would first receive it. */
export function render(element: ReactElement): string {
  return renderToStaticMarkup(privacyOn ? createElement(PrivacyProvider, { value: true }, element) : element);
}

/* ---------------------------------------------------------------------------
   Reading the markup back.

   REGEX OVER HTML IS NORMALLY A MISTAKE, and it is the right tool for exactly
   these questions: they are about whether a substring is present, how many
   times a tag opens, and whether a figure was printed. Parsing into a DOM would
   buy selectors nothing here needs and cost a dependency this repository does
   not have.
--------------------------------------------------------------------------- */

/** How many times a tag opens. `count(html, "h1")` is the page contract's own question. */
export function count(html: string, tag: string): number {
  return (html.match(new RegExp(`<${tag}[\\s>]`, "g")) ?? []).length;
}

/**
 * The text of the first element carrying `data-slot="…"`, tags stripped.
 *
 * THROUGH THE SCANNER, BECAUSE THE FIRST VERSION READ TO THE END OF THE
 * DOCUMENT. `html.slice(from)` from the slot to the end returns the rest of the
 * page: a tile's "value" came back as its figure, its reason and every tile
 * after it, so `/^dash$/` could never match and the withheld sweep passed by
 * checking nothing. Found by an assertion that expected "0" and got "0 holdings
 * recorded yet" — the same shape of bug the sweep exists to catch, one layer
 * down, in the test.
 */
export function slotText(html: string, slot: string): string | null {
  const el = element(html, `data-slot="${slot}"`);
  return el === null ? null : text(el);
}

/** Everything a reader would see, with tags and entities resolved. */
export function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Figures a screen must never print, whatever produced them.
 *
 * `NaN` AND `Infinity` REACH THE PAGE AS WORDS. A division by zero renders as
 * "€∞" or "NaN" and looks like a rendering quirk rather than arithmetic that
 * went wrong — the browser suite checked for these and it was right to.
 * "undefined" is the same failure one layer up, and `[object Object]` is a
 * record where a figure was meant — the overview's own browser sweep listed all
 * four together and it was right to.
 */
export const FORBIDDEN = /NaN|Infinity|undefined|\[object Object\]|�/;

/* ---------------------------------------------------------------------------
   Reading the markup as a tree.

   THE CLAIMS BELOW ARE ABOUT STRUCTURE, NOT SUBSTRINGS — "nothing renders above
   the figure", "the stat row is at most four tiles", "this tile's own reason".
   Each one asks for an element's children or its attributes, which a substring
   search cannot answer. So: a scanner, forty lines, no dependency.

   IT IS NOT AN HTML PARSER AND MUST NOT BECOME ONE. It handles what
   `renderToStaticMarkup` emits and nothing else: attribute-quoted markup, void
   elements self-closed (`<br/>`, `<img …/>`), everything else with a closing
   tag, and `<`, `>`, `&` escaped inside text. That is a narrow, known input —
   the moment a test needs a selector engine, the test is asking a layout
   question and belongs in Playwright.
--------------------------------------------------------------------------- */

const VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "source", "track", "wbr",
]);

const TAG = /<(\/?)([a-zA-Z][^\s/>]*)([^>]*)>/g;

/** The whole element carrying `attr`, opening tag to closing, or null. */
export function element(html: string, attr: string): string | null {
  const at = html.indexOf(attr);
  if (at === -1) return null;
  const from = html.lastIndexOf("<", at);
  return elementAt(html, from);
}

function elementAt(html: string, from: number): string | null {
  const open = html.slice(from, html.indexOf(">", from) + 1);
  const tag = /^<([a-zA-Z][^\s/>]*)/.exec(open)?.[1];
  if (!tag) return null;
  if (open.endsWith("/>") || VOID.has(tag.toLowerCase())) return open;

  TAG.lastIndex = from + open.length;
  for (let m = TAG.exec(html), depth = 1; m; m = TAG.exec(html)) {
    const [whole, closing, name] = m;
    if (VOID.has(name.toLowerCase()) || whole.endsWith("/>")) continue;
    depth += closing ? -1 : 1;
    if (depth === 0) return html.slice(from, m.index + whole.length);
  }
  return null;
}

/** The element's own children, each as its own markup. Text nodes are not children. */
export function children(el: string): string[] {
  const inner = el.slice(el.indexOf(">") + 1, el.lastIndexOf("</"));
  const out: string[] = [];
  for (let i = inner.indexOf("<"); i !== -1; i = inner.indexOf("<", i)) {
    const child = elementAt(inner, i);
    if (!child) break;
    out.push(child);
    i += child.length;
  }
  return out;
}

/** An attribute's value on the element's own opening tag. */
export function attr(el: string, name: string): string | null {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(el.slice(0, el.indexOf(">") + 1))?.[1] ?? null;
}

/** Whether the opening tag carries `name` at all — `data-withheld=""` is present. */
export function has(el: string, name: string): boolean {
  return new RegExp(`\\s${name}(=|[\\s/>])`).test(el.slice(0, el.indexOf(">") + 1));
}

/** Every element carrying `data-slot="slot"`, in document order. */
export function all(html: string, slot: string): string[] {
  const out: string[] = [];
  const needle = `data-slot="${slot}"`;
  for (let at = html.indexOf(needle); at !== -1; at = html.indexOf(needle, at + 1)) {
    const el = elementAt(html, html.lastIndexOf("<", at));
    if (el) out.push(el);
  }
  return out;
}

/** Tags a browser sets inline, so their text runs on with whatever is beside it. */
const INLINE = new Set([
  "span", "a", "b", "i", "em", "strong", "small", "sup", "sub", "code",
  "abbr", "time", "tspan", "bdi", "mark", "s", "u",
]);

/**
 * A utility class that puts an element on its own line.
 *
 * TAILWIND IS WHERE `display` IS DECLARED IN THIS CODEBASE, so it is where this
 * has to read it from — and it has to look at the PARENT too, because a flex
 * container's children are block-level boxes whatever their tag is. Both cases
 * are real and both were found by a false positive: Subscriptions writes a row's
 * figure and its unit as two `<span class="block">`s, and the committed-spend
 * card writes "€1,010" and "a month, already committed" as two bare spans inside
 * a `flex` with a gap. A browser lays all four out on separate lines and
 * `innerText` — which the browser suite scanned — inserts the breaks; reading
 * them as inline glues "€1,010a" and reports a defect that is not on the screen.
 *
 * `inline-flex` and `inline-grid` are inline-level and stay inline.
 */
const BLOCKISH = /(?<![-\w])(?:block|flex|grid|table)(?![-\w])/;

const classOf = (tag: string) => /\sclass="([^"]*)"/.exec(tag)?.[1] ?? "";

/**
 * `innerText`, near enough, without a layout engine.
 *
 * `text()` PUTS A SPACE WHERE EVERY TAG WAS, which is right for asking whether a
 * sentence is present and wrong for asking whether a figure was glued to the
 * word after it: `<span>3,000</span>of` reads back as "3,000 of" and the defect
 * disappears. So this closes inline elements up and breaks the line at
 * everything else, which is what a browser does and what the glue sweep needs to
 * survive the port instead of becoming a check that cannot fail.
 */
export function reading(html: string): string {
  /* Whether the ELEMENT WE ARE INSIDE lays its children out as blocks. One entry
     per open element, so a `<span>` in a flex row breaks and the same `<span>`
     in a paragraph does not. */
  const flexish: boolean[] = [];

  return html
    .replace(TAG, (whole, closing: string, name: string) => {
      const parentBlocks = flexish[flexish.length - 1] ?? false;
      const tag = name.toLowerCase();
      const selfClosing = whole.endsWith("/>") || VOID.has(tag);

      if (closing) flexish.pop();
      else if (!selfClosing) flexish.push(BLOCKISH.test(classOf(whole)));

      const inline = INLINE.has(tag) && !parentBlocks
        && !BLOCKISH.test(closing ? "" : classOf(whole));
      return inline ? "" : "\n";
    })
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[\n ]*/g, "\n")
    .trim();
}

/* ---------------------------------------------------------------------------
   The page contract, as one function.

   IT WAS FIFTY-FIVE BROWSER TESTS: four sweeps over thirteen routes, each
   loading a route to read a string out of it. Every one of the four is a claim
   about markup, so all four are here, and a view asserts them against a fixture
   it chose — which is the part the browser suite could not do. On CI the routes
   were empty and on a laptop they were somebody's real finances; neither run
   could see the state the other was in, and the empty one is where four routes
   were found rendering no `h1` at all.

   WHAT STAYED BEHIND is where the figure landed (y<160), how many screens long
   the page is, and the rail's breakpoint. Those need a viewport and they are
   nearly all that is left in `smoke.spec.ts`.
--------------------------------------------------------------------------- */

/** Every dash a reader could mistake for a figure: em, en, hyphen, minus. */
const DASH = /^[—–\-−]$/;

/** A digit welded to the next word — "3,000is", "12days". Deliberately narrow. */
const GLUE = /\d(?:is|are|was|were|and|of|from|to|in|on|the|a)\b/g;

/** A "reason" that only restates the absence the reader can already see. */
const EMPTY_REASON = /^(not available|unavailable|no data|n\/a)\.?$/;

type Figure = { value: string; reason: string; withheld: boolean };

/**
 * The hero, read the way the page contract asks about it.
 *
 * THE MARK IS ON `Hero`'S OWN `<section>` AND `page-hero` IS `Page`'S WRAPPER
 * AROUND IT, so asking the wrapper returns false for every withheld hero that
 * has ever rendered — the browser suite did exactly that and passed on the real
 * database, where no hero is withheld. Scoped to the hero's markup and looking
 * through it, rather than at the whole document, which is the other way to make
 * this check unfailable.
 */
export function heroOf(html: string): Figure | null {
  const el = element(html, 'data-slot="page-hero"');
  if (el === null) return null;
  return {
    value: slotText(el, "hero-value") ?? "",
    reason: slotText(el, "hero-reason") ?? "",
    withheld: has(el, "data-withheld") || /\sdata-withheld[=\s/>]/.test(el),
  };
}

type Tile = { label: string; value: string; reason: string; withheld: boolean };

/** The stat tiles, read BY NAME rather than by position. */
export function tiles(html: string): Tile[] {
  return all(html, "stat").map((el) => ({
    label: slotText(el, "stat-label") ?? "",
    value: slotText(el, "stat-value") ?? "",
    reason: slotText(el, "stat-reason") ?? "",
    withheld: has(el, "data-withheld"),
  }));
}

/**
 * Asserts everything the four browser sweeps asserted about a rendered page.
 *
 * ONE FUNCTION, CALLED PER FIXTURE, because the alternative is ten files each
 * rediscovering that a withheld tile owes the reader a reason. `where` names the
 * fixture — "/budget, nothing recorded" — and every message carries it, since a
 * contract failure is only actionable with the state attached.
 */
/** The markup minus what `Dt` rendered and what a source wrote verbatim. */
function withoutDatesTheAppFormats(html: string): string {
  return html
    .replace(/<time\b[^>]*>[\s\S]*?<\/time>/g, "")
    .replace(/<(\w+)\b[^>]*\bdata-verbatim\b[^>]*>[\s\S]*?<\/\1>/g, "");
}

/** The card's slots in the only order `Page` draws them. */
const SLOT_ORDER = ["page-hero", "page-notices", "page-stats"];

export function pageContract(
  html: string, where: string,
  /**
   * Tiles allowed to print a dash without the withheld mark, by label.
   *
   * AN ARGUED DASH IS A LEGITIMATE ANSWER IN THIS CODEBASE, and the argument
   * lives at the call site behind `figure-audit: keeps its dash because …` —
   * `src/lib/__tests__/figure-audit.test.ts` is the mechanism. A rendered page
   * cannot see a source comment, and the browser sweep had no exemption at all:
   * it asserted "no dash unless marked withheld" over routes where every figure
   * happened to compute, so it never met a property with no loan and never had
   * to decide. Naming the tile here is that decision, made where somebody
   * reading the failure will see it.
   */
  { dashes = [] }: { dashes?: string[] } = {},
): void {
  /* EXACTLY ONE h1, AND IT IS THE PAGE'S OWN. `Hero` renders its label as one;
     a heading in the app bar is not a heading for the content.

     BOTH SHAPES, AND THIS IS WHY THE CLAIM DID NOT MOVE WHEN THE CARD WENT.
     `PageTitle` renders the h1 on a route that leads with a title, so removing a
     bordered box does not remove the structure a screen-reader user navigates by
     — which is the one thing a route with no figure could plausibly have lost. */
  assert.equal(count(html, "h1"), 1, `${where}: needs exactly one h1`);

  /* THE SHELL, AND TWO LEGAL SHAPES TO LEAD IT WITH. A route reports a figure and
     leads with the hero card, or it reports nothing and leads with a page title —
     the second being a named list, `TITLE_ROUTES` in `lib/page-contract.ts`, and
     that list is asserted against the source in `design-system.test.ts`. A
     rendered page cannot know its own route, so what is checked here is that the
     page took ONE of the two shapes and took it completely.

     MUTATION-TESTED, LIKE BOTH HALVES BEFORE IT. Deleting any one of the four
     assertions below turns "…and the contract would fire on either shape rendered
     wrong" in `design-system.test.ts` red, and making `Page`'s title branch draw a
     card again turns the test above it red. That test matches the failure MESSAGE
     rather than merely expecting a throw, which is what the mutation run taught:
     every mutant here trips more than one assertion, so "it threw" cannot say
     which of them is load-bearing. */
  const page = element(html, 'data-slot="page"');
  assert.ok(page, `${where}: does not use the Page shell`);
  /* A GREETING MAY COME FIRST, and then the hero card leads what follows. Which
     routes may greet is `GREETING_ROUTES`, asserted against the source in
     `design-system.test.ts`; a rendered page cannot know its route, so this checks
     the shape only — a greeting, then everything else exactly as before. */
  const kids = children(page);
  const greeted = attr(kids[0] ?? "", "data-slot") === "page-greeting";
  const lead = kids[greeted ? 1 : 0] ?? "";
  const shape = attr(lead, "data-slot");
  if (greeted) assert.equal(shape, "hero-card", `${where}: a greeting leads something other than the hero card`);

  /* THE CARD IS GONE, NOT JUST EMPTY. Settings' exemption licensed no figure and
     was read as an empty card — a bordered box whose contents were the word
     already in the sidebar and again in the app bar. So the title shape is
     asserted negatively too: a page cannot draw both, and a hero rendered
     anywhere on a titled route means the box came back. */
  const card = shape === "page-title" ? null : lead;
  if (card === null) {
    assert.equal(element(html, 'data-slot="hero-card"'), null,
      `${where}: leads with a page title and still draws a hero card`);
    assert.equal(element(html, 'data-slot="page-hero"'), null,
      `${where}: leads with a page title and renders a hero as well`);
  } else {
    /* NOTHING ABOVE THE FIGURE — two checks, not one, because the claim and its
       caveats share a card: the card leads the page and the figure leads the
       card. Checking only the first lets a notice slide above the number inside
       the card, which is the shape the contract exists to prevent. */
    assert.equal(shape, "hero-card",
      `${where}: leads with neither a hero card nor a page title`);
    assert.equal(attr(children(card)[0] ?? "", "data-slot"), "page-hero",
      `${where}: renders something above its figure, inside the card`);

    /* HERO → NOTICES → STATS, inside the card. A caveat sits under the figure it
       qualifies and above the tiles, so a stat row that slid above the notices would
       separate the claim from its qualification by four tiles. Read off the named
       slots, so a card with no notices or no stats is not a failure. */
    const order = children(card).map((c) => attr(c, "data-slot"))
      .filter((s) => s === "page-hero" || s === "page-notices" || s === "page-stats");
    const sorted = [...order].sort((a, b) => SLOT_ORDER.indexOf(a!) - SLOT_ORDER.indexOf(b!));
    assert.deepEqual(order, sorted, `${where}: the card's parts are out of order (hero, notices, stats)`);
  }

  /* NO ASSIST, ON ANY PAGE (#180). The order was hero → notices → stats → assist →
     sections, and the fourth slot held the page's one AI affordance. Khipu calls no
     model now, the `Assist` component and the slot are gone, and a region carrying
     its mark means one was hand-rolled back. Then come the sections. */
  assert.equal(element(html, 'data-slot="assist"'), null, `${where}: renders an Assist region`);

  /* ARITHMETIC THAT WENT WRONG REACHES THE PAGE AS A WORD. A division by zero
     renders "NaN" or "€∞" and reads as a rendering quirk. */
  assert.doesNotMatch(reading(html), FORBIDDEN, `${where}: rendered a non-figure as a figure`);

  /* A DATE THE APP WROTE GOES THROUGH `Dt`, ON EVERY VIEW. The rule existed and
     was enforced only by a browser sweep tagged @mutates — it has to change the
     reader's date format to tell a formatted date from a raw one, so it never
     ran by default, and when it did it died on a broken Settings click before
     reaching any page. Meanwhile raw ISO strings reached the Accounts table, the
     sync feed and the Import history, each found by eye and fixed one page at a
     time.

     HERE IT NEEDS NO FORMAT CHANGE AT ALL, which is the whole trick. `Dt`
     renders `<time>`; a date anywhere else in the markup was written by hand.
     So the check is "no YYYY-MM-DD outside a <time>", on every view test, on
     every CI run. `data-verbatim` is the sweep's other exemption, kept: a bank's
     own description — "bunq Payday 2026-07-23" — is data the app echoes, not a
     date it wrote. */
  const raw = reading(withoutDatesTheAppFormats(html)).match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  assert.deepEqual(raw, [], `${where}: renders a raw ISO date instead of going through Dt`);

  const glued = reading(html).match(GLUE) ?? [];
  assert.deepEqual(glued, [], `${where}: a figure is glued to the word after it`);

  /* THE HERO IS A FIGURE TOO, and the page's biggest. A value, or a mark with a
     reason under it — never a bare dash, and never a withheld figure that says
     nothing about why. */
  const hero = heroOf(html);
  /* A HERO THAT IS A TITLE IS NOT A FIGURE — Settings renders a heading and a
     description with no number anywhere, which is correct for a page of
     controls. The absence of the value slot is what tells them apart. */
  if (hero && element(html, 'data-slot="hero-value"')) {
    assert.notEqual(hero.value, "", `${where}: the hero has a figure slot and nothing in it`);
    if (DASH.test(hero.value)) {
      assert.ok(hero.withheld, `${where}: the hero shows a bare dash and is not marked withheld`);
      assert.ok(hero.reason.length > 8, `${where}: the hero is withheld and says nothing about why`);
      assert.doesNotMatch(hero.reason.toLowerCase(), EMPTY_REASON,
        `${where}: the hero says it is unavailable, which a reader knew`);
    }
    if (hero.withheld) {
      assert.match(hero.value, DASH, `${where}: a withheld hero has to be marked, not blank`);
      assert.doesNotMatch(hero.value, /0/, `${where}: a withheld figure rendered as a zero`);
    }
  }

  for (const t of tiles(html)) {
    if (DASH.test(t.value) && !dashes.includes(t.label)) {
      assert.ok(t.withheld,
        `${where}: the "${t.label}" tile shows "${t.value}" and is not marked withheld, `
        + "so nothing says whether to wait, import something, or do nothing");
    }
    if (!t.withheld) continue;
    assert.notEqual(t.label, "", `${where}: a withheld tile dropped its own label`);
    assert.match(t.value, DASH, `${where}: a withheld tile has to be marked, not blank`);
    assert.ok(t.reason.length > 8,
      `${where}: the "${t.label}" tile is withheld and says nothing about why`);
    assert.doesNotMatch(t.reason.toLowerCase(), EMPTY_REASON,
      `${where}: the "${t.label}" tile says it is unavailable, which a reader knew`);
    assert.doesNotMatch(t.value, /0/, `${where}: a withheld figure rendered as a zero`);
  }

  /* FOUR TILES, AND THE CAP IS COUNTED WHERE THE ROW NOW IS. The browser sweep
     read `[data-slot="page"] > .grid`, and the stats moved inside the hero card
     — so it has been asserting `0 <= 4` on every route since. A check that
     cannot fail is worse than no check, because the page looks guarded.

     AND IT HAPPENED AGAIN, ONE LEVEL DOWN: this read the row as the card child whose
     class starts with "grid ", and `StatRow`'s class starts with "group/stats grid",
     so it found nothing. It reads the named slot now (#180). */
  const row = children(card ?? "").find((c) => attr(c, "data-slot") === "page-stats");
  if (row) {
    const n = children(row).length;
    assert.ok(n <= 4, `${where}: has a stat row of ${n}`);
  }
}

/* ---------------------------------------------------------------------------
   Privacy mode, as one function beside the page contract (khipu-private#369).

   THE GATE IS THE RENDERED VIEW, NOT A GREP OF THE SOURCE. An amount reaches the
   screen as JSX children, a table cell's `render`, a `value` prop and a template
   string inside prose; the date-format work met the same four shapes and three
   greps each left survivors. What a view renders is what a shared screen shows,
   so that is what is read: every currency amount (`amountPattern()`, which has
   its own literal test) must sit inside a `<Money>` marker.

   HOW A VIEW TEST USES IT — one line, already in every view test that renders an
   amount, keyed by the route the view serves:

     test("PRIVACY: …", (t) => privacyContract(t, "/budget", () => draw()));

   The draw runs with privacy on and the markup is checked for every route.
--------------------------------------------------------------------------- */

/** Elements whose markup the privacy check does not read, cut out whole. */
function cut(html: string, skip: (open: string) => boolean): string {
  const open = /<([a-zA-Z][^\s/>]*)([^>]*)>/g;
  let out = "", from = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    if (!skip(m[0])) continue;
    const el = elementAt(html, m.index) ?? m[0];
    out += html.slice(from, m.index);
    from = m.index + el.length;
    open.lastIndex = from;
  }
  return out + html.slice(from);
}

const isMarker = (open: string) => /\sdata-slot="money"/.test(open);
/* AN EXEMPTION NAMED IN THE MARKUP, with a reason `lib/privacy-exempt.ts` lists.
   An unlisted reason is NOT skipped: `privacyCheck` refuses it by name first. */
const isExempt = (open: string) => isPrivacyExemptReason(attr(open, "data-privacy-exempt") ?? "");
/* NOT PAINTED, SO NOT ON A SHARED SCREEN. A chart's screen-reader list is the
   one real case, and privacy mode is about what someone watching can read. A
   `<style>` is here too: EvilCharts writes one per chart, and CSS is not text. */
const isUnpainted = (open: string) =>
  /^<(style|script)\b/i.test(open) || /(?<![-\w])sr-only(?![-\w])/.test(classOf(open));

/**
 * Asserts no currency amount in `html` is outside a `<Money>` marker, and that
 * every marker is one privacy mode can reveal.
 *
 * `html` must be a privacy-ON render — `privacyContract` draws one. Text nodes
 * and `title` attributes are read, because a tooltip shows on hover; accessible
 * names (`aria-label`) are not, because they are the reader's own screen reader.
 */
export function privacyCheck(html: string, where: string): void {
  const markers = all(html, "money");
  for (const m of markers) {
    assert.equal(attr(m, "tabindex"), "0",
      `${where}: a <Money> marker is not focusable, so a keyboard cannot reveal it — `
      + "was the view drawn through privacyContract, with privacy on?");
    assert.ok(!has(m, "aria-hidden"), `${where}: a <Money> marker is aria-hidden, which hides the figure from a screen reader`);
  }

  for (const r of html.matchAll(/\sdata-privacy-exempt="([^"]*)"/g)) {
    assert.ok(isPrivacyExemptReason(r[1] ?? ""),
      `${where}: data-privacy-exempt="${r[1]}" is not a reason lib/privacy-exempt.ts lists`);
  }

  const rest = cut(cut(cut(html, isMarker), isUnpainted), isExempt);
  const every = new RegExp(amountPattern().source, "g");
  const leaks: string[] = [];
  const shown = reading(rest);
  for (const m of shown.matchAll(every)) {
    const at = m.index ?? 0;
    leaks.push(`"${m[0]}" in "…${shown.slice(Math.max(0, at - 30), at + m[0].length + 30).replace(/\n/g, " ")}…"`);
  }
  for (const t of rest.matchAll(/\stitle="([^"]*)"/g)) {
    const title = text(t[1] ?? "");
    if (every.test(title)) leaks.push(`title "${title}"`);
    every.lastIndex = 0;
  }
  assert.deepEqual(leaks, [],
    `${where}: an amount outside <Money> shows with privacy on — use <Money n={…} currency={…} /> `
    + `or <WithAmounts text={…} />:\n  ${leaks.join("\n  ")}`);
  /* LAST, so a view with no marker yet is told where its amounts are rather than
     only that it has none. */
  assert.ok(markers.length > 0,
    `${where}: no amount to check — draw a fixture that has amounts, or the check proves nothing`);
}

/**
 * The privacy check for one route's view.
 *
 * `draw` is called with privacy ON — `render` wraps the element in the provider
 * for the duration — so markers carry their tab stop exactly as the frame's
 * would. Call it with the populated fixture: an empty one has no amount to check.
 */
export function privacyContract(t: TestContext, route: string, draw: () => string): void {
  privacyOn = true;
  let html: string;
  try {
    html = draw();
  } finally {
    privacyOn = false;
  }
  privacyCheck(html, route);
}
