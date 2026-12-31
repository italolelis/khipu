import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { Page, PageTitle } from "@/components/ui/page";
import { FRAMELESS_ROUTES, GREETING_ROUTES, TITLE_ROUTES } from "@/lib/page-contract";
import { placeEntries } from "@/lib/command-palette";
import { NAMED_ROUTES, NAV_ITEMS } from "@/lib/navigation";
import { pageContract, render } from "../../views/__tests__/render";

/* ---------------------------------------------------------------------------
   Two molecules that had been copied instead of shared, and the grep that keeps
   them shared.

   THIS IS THE FAILURE THE DESIGN SYSTEM WAS BUILT AGAINST, happening again in
   two new places. docs/concepts/design.md records four hand-rolled AI cards drifting apart on
   line height, and twenty `Card`+`CardHeader` copies before `Section`. Dates were
   the next one: twenty-four raw `<input type="date">` across twelve files, each
   pasting the input classes, each free to drift, and nobody had noticed a date
   was a molecule at all.

   A GREP, BECAUSE THE REAL LOOP IS AN AUDIT NOBODY RUNS. The same technique
   `equity-privacy.test.ts` uses on the filesystem and `react-hazards.test.ts`
   uses on what the browser cannot reach: it costs a millisecond, and the way
   these regress is somebody in a hurry copying the field next to theirs.

   IT ASSERTS IT CAN SEE THE FILES FIRST. A grep over nothing passes forever, and
   `figure-audit` learnt that the hard way.
--------------------------------------------------------------------------- */

/* `src/app` TOO, THOUGH NOTHING THERE RENDERS AN INPUT TODAY. A guard scoped to
   where the problem happens to live is a guard the next folder escapes, and a
   route handler with a form in it is not an unlikely thing. */
const ROOTS = ["src/components", "src/views", "src/app"];
const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

/** Every .tsx under the roots, so a new folder cannot escape the rule. */
function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".tsx")) out.push(p);
    }
  };
  ROOTS.forEach(walk);
  return out;
}

test("the guard can see the files it claims to guard", () => {
  const all = sources();
  assert.ok(all.length > 40, `only found ${all.length} components — the walk is broken`);
  assert.ok(all.includes("src/components/ui/date-input.tsx"));
  assert.ok(all.includes("src/components/category-picker.tsx"));
});

test("A DATE IS `DateInput`, NOT A RAW INPUT", () => {
  /* The native control is the right one — it ships the keyboard model, the
     locale's week start and the screen-reader semantics, and a hand-built
     calendar would have to re-earn all three. What must not spread again is
     twelve files each deciding how it looks. */
  const offenders = sources()
    .filter((f) => f !== "src/components/ui/date-input.tsx")
    .flatMap((f) => read(f).split("\n")
      .map((line, i) => ({ f, i, line }))
      .filter(({ line }) => /<input[^>]*type="date"/.test(line))
      .map(({ f, i, line }) => `${f}:${i + 1}  ${line.trim().slice(0, 70)}`));

  assert.deepEqual(offenders, [],
    "raw date inputs are back:\n  " + offenders.join("\n  "));
});

test("…and the date guard would fire if one were", () => {
  // Mutation-checked both ways round, like the page contract.
  assert.match('<input type="date" className={x} />', /<input[^>]*type="date"/);
  assert.ok(!/<input[^>]*type="date"/.test("<DateInput className={x} />"));
});

/* ---------------------------------------------------------------------------
   FIVE SIZES, ONE FACE, AND COLOURS WITH A MEANING (ADR-0048).

   The theme clears Tailwind's scale, so a sixth size class prints at the size around it
   and an unknown colour variable prints nothing: both look like a small mistake on one
   screen, never like an error. An ARBITRARY value is worse, because it works. There were
   twenty-four sizes from 8px to 46px and every one of them had a reason at the time.

   READ OUT OF THE CODE AND NOT THE COMMENTS, which name the classes they replaced.
--------------------------------------------------------------------------- */

const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** A size that is not `text-sm`, `text-base`, `text-xl`, `text-2xl` or `text-6xl`. */
const OTHER_SIZE = /\btext-(?:xs|lg|[3-57-9]xl|\[(?:length:)?[\d.]+(?:px|r?em|%|vw)\]|\[(?:clamp|calc)\()/;
/** A face or a weight the app does not load. Three weights are vendored: 400, 500 and 600. */
const OTHER_FACE = /\bfont-(?:serif|display|heading|thin|extralight|light|bold|extrabold|black)\b|\bfont-\[/;
/** A colour named by its place in a list, or one of Tailwind's own. A shade over the page or on a filled button may be black or white. */
const OTHER_COLOUR = /--(?:chart|series|cat|slot|palette)-\d|\b(?:text|bg|border|ring|fill|stroke|from|via|to|decoration|outline)-(?:chart-\d|(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}|\[#)/;

/* The API's reference page and the page that replaces a crashed root layout load no
   stylesheet of ours, so neither can read a token. They are `.ts` under `src/api` and
   an inline style, and nothing here reaches them. */
const offending = (rule: RegExp) => sources().filter((f) => !f.includes("/__tests__/")).flatMap((f) =>
  code(read(f)).split("\n").filter((line) => rule.test(line)).map((line) => `${f}  ${line.trim().slice(0, 100)}`));

test("A SIZE IS ONE OF THE FIVE", () => {
  assert.deepEqual(offending(OTHER_SIZE), [], "a sixth text size. Use weight, muted ink or space (docs/concepts/design.md)");
});

test("A FACE IS THE APP'S OWN, in a weight that is loaded", () => {
  assert.deepEqual(offending(OTHER_FACE), [], "another face, or a weight the browser would have to fake");
});

test("A COLOUR IS A TOKEN WITH A MEANING, never a number in a palette", () => {
  assert.deepEqual(offending(OTHER_COLOUR), [], "take it from lib/buckets.ts or ui/tone.ts, which say what each colour is for");
});

test("…and each of the three would fire, and lets the real classes through", () => {
  for (const c of ["text-xs", "text-lg", "text-3xl", "text-[13px]", "text-[0.8rem]", "sm:text-[clamp(2rem,4vw,3rem)]"]) {
    assert.match(`className="p-2 ${c} tnum"`, OTHER_SIZE, c);
  }
  for (const c of ["text-sm", "text-base", "text-xl", "text-2xl", "text-6xl", "text-muted-foreground", "text-[var(--pos)]"]) {
    assert.doesNotMatch(`className="${c}"`, OTHER_SIZE, c);
  }
  for (const c of ["font-serif", "font-display", "font-bold", "font-[Inter]"]) assert.match(`"${c}"`, OTHER_FACE, c);
  for (const c of ["font-mono", "font-medium", "font-semibold"]) assert.doesNotMatch(`"${c}"`, OTHER_FACE, c);
  for (const c of ["var(--chart-1)", "bg-chart-3", "text-emerald-600", "bg-[#4448cf]"]) assert.match(`"${c}"`, OTHER_COLOUR, c);
  for (const c of ["var(--own-1)", "bg-surface-2", "text-pos", "bg-black/50"]) assert.doesNotMatch(`"${c}"`, OTHER_COLOUR, c);
  // A comment may name what was replaced.
  assert.equal(code('/* was text-xs */ a // and font-serif').includes("text-xs"), false);
});

test("A LONG EXPLANATION GOES BEHIND THE ICON, and a short one does not", () => {
  /* Every hint in the app is rendered by `Field`, so the rule lives in one
     comparison. Both halves matter: hiding all of them put nine icons down one
     dialog, which is its own noise, and hiding none of them buried the controls
     in prose. A dialog that renders its own hint has forked the primitive. */
  const field = read("src/components/ui/field.tsx");
  assert.match(field, /from "\.\/info"/, "Field no longer routes long hints through Info");
  assert.match(field, /INLINE_HINT_CHARS/, "the length rule is gone, so it is all-or-nothing again");
  assert.match(field, /hint\.length <= INLINE_HINT_CHARS/);
});

test("the explanation stays reachable when it is not shown", () => {
  /* Hiding text from a screen reader would not be tidying, it would be deleting.
     `Info` keeps it in the DOM and points the control at it, so the quiet state
     is quiet for the eye only. */
  const info = read("src/components/ui/info.tsx");
  assert.match(info, /sr-only/, "the shut state hides the text from everybody");
  assert.match(info, /aria-expanded/);
  assert.match(info, /aria-controls/);
});

/* ---------------------------------------------------------------------------
   A NUMBER FIELD THAT ACCEPTED LETTERS, AND DID NOT SAY SO.

   `ddd6.72` was typed into a strike field and taken as €6.72, with the echo
   underneath confirming the figure as though nothing had happened. Two
   reasonable decisions met: `inputMode="decimal"` is a hint to a phone keyboard
   and stops nothing on a laptop, and `parseAmount` strips anything that is not a
   digit or a separator — deliberately, so pasting "€ 1.234,56" works.

   The parser keeps stripping. The refusal moved to the keystroke, because a
   field that silently discards half of what was typed will one day discard the
   half that mattered — and on a strike, that is a share price out by whatever
   the reader did not notice.
--------------------------------------------------------------------------- */

test("A NUMBER FIELD IS `NumberInput`, NOT AN inputMode HINT", () => {
  /* THE EMAILED CODE IS NOT A NUMBER, and is the one other exemption (khipu-private#306). It is
     six DIGITS, leading zeros and all, so `NumberInput` — which parses an amount —
     would eat the zeros; and the hazard this guard exists for, letters accepted
     and silently discarded, does not apply, because the field's `onChange` is
     `cleanCode`, which keeps the digits and is tested for pasted input. */
  const offenders = sources()
    .filter((f) => f !== "src/components/ui/number-input.tsx" && f !== "src/views/SignIn.tsx")
    .flatMap((f) => read(f).split("\n")
      .map((line, i) => ({ f, i, line }))
      .filter(({ line }) => /inputMode="(decimal|numeric)"/.test(line))
      .map(({ f, i, line }) => `${f}:${i + 1}  ${line.trim().slice(0, 70)}`));

  assert.deepEqual(offenders, [],
    "a raw numeric input is back — it will accept letters:\n  " + offenders.join("\n  "));
});

test("…and the number guard would fire if one were", () => {
  /* Two tests carried the same title before this, so the run printed the line
     twice and a failure named neither. */
  assert.match('<input inputMode="decimal" />', /inputMode="(decimal|numeric)"/);
  assert.ok(!/inputMode="(decimal|numeric)"/.test("<NumberInput value={x} />"));
});

test("THE FILTER KEEPS BOTH SEPARATORS AND REFUSES LETTERS", () => {
  /* Asserted against the pattern itself rather than a rendered component,
     because what matters is which characters survive. Both separators have to,
     or the field would reject the way half of Europe writes money — the parser
     resolves "1.500" against "1,500" by rule, and it cannot do that for input it
     never receives. */
  const src = read("src/components/ui/number-input.tsx");
  const m = src.match(/const ALLOWED = (\/[^\n]*\/g);/);
  assert.ok(m, "the filter is gone or renamed");

  const strip = (v: string) => v.replace(new RegExp(m![1]!.slice(1, -2), "g"), "");
  assert.equal(strip("ddd6.72"), "6.72", "letters got through");
  assert.equal(strip("1.234,56"), "1.234,56", "a European amount was mangled");
  assert.equal(strip("1 234,56"), "1 234,56", "a French amount was mangled");
  assert.equal(strip("12e5"), "125", "exponent notation is not a number anybody types here");
  assert.equal(strip("€100"), "100");
  /* AND NOT A MINUS. An `allowNegative` prop was written first and had no call
     sites — every field is a count, a price, an area, a rate or a span of months,
     and the two arguable ones are refused downstream anyway. This asserts the
     option is really gone rather than dormant, because a dead branch is one
     nobody notices is wrong until something finally takes it. */
  assert.equal(strip("-42"), "42");
  /* THE DECLARATION, NOT THE WORD. The comment above the filter explains why the
     option was removed and naming it there is the point of the comment — a grep
     that could not tell those apart would forbid writing down the reason. */
  assert.ok(!/allowNegative\??:/.test(src), "the unused option is back");
});

test("CHOOSING A CATEGORY IS `CategoryPicker`, NOT A HAND-ROLLED SELECT", () => {
  /* Six of these existed, each mapping the category list into `<option>`s and
     each free to drift — and two already had: one called the empty choice
     "— uncategorised —" and another "Uncategorised", and only one grouped by
     Bucket. None of it mattered while a Category was a flat list of names, and
     a Category is about to gain a parent.

     THE EMPTY CHOICE IS THE TELL, and this grep is narrow on purpose. A raw
     `<option value={x.id}>` cannot be distinguished from an account picker by
     shape, and demanding one of those too is a different ticket; but every
     category picker offers a way to choose no category, and nothing else does.
     So this catches the next hand-rolled picker at the line it will certainly
     contain, and makes no claim to catch one written without it.

     ANYWHERE IN THE OPTION'S TEXT, not just at the start. The first version of
     this grep anchored the word, and the merge dialog says "Leave
     uncategorised" — a sixth picker the ticket's own count of five had missed,
     sitting in the settings screen, invisible to the guard written to find it. */
  const offenders = sources()
    .filter((f) => f !== "src/components/category-picker.tsx")
    .flatMap((f) => read(f).split("\n")
      .map((line, i) => ({ f, i, line }))
      .filter(({ line }) => /<option[^>]*>[^<]*[Uu]ncategorised/.test(line))
      .map(({ f, i, line }) => `${f}:${i + 1}  ${line.trim().slice(0, 70)}`));

  assert.deepEqual(offenders, [],
    "a category select was hand-rolled again:\n  " + offenders.join("\n  "));
});

test("…and the category guard would fire on any of the six it replaced", () => {
  /* Mutation-checked both ways round, and against all three spellings of the
     empty choice the six had between them — the wording is the only thing this
     grep has to go on, so a variant it cannot see is a variant it cannot guard.
     "Leave uncategorised" is here because the first version of the pattern
     missed exactly that one. */
  const hand = /<option[^>]*>[^<]*[Uu]ncategorised/;

  assert.match('<option value="">Uncategorised</option>', hand);
  assert.match('<option value="">— uncategorised —</option>', hand);
  assert.match('<option value="">Leave uncategorised</option>', hand);
  assert.match('<option value="none">Uncategorised</option>', hand);

  assert.ok(!hand.test('<CategoryPicker leading={[{ value: "", label: "Uncategorised" }]} />'),
    "the component's own call sites name the label too, and must not trip it");
  assert.ok(!hand.test('<datalist id="cats">{categories.map((c) => <option value={c.name} />)}'),
    "the rule dialog names a category rather than choosing one");
});

test("A FIELD SAYS WHEN IT MAY BE SKIPPED", () => {
  /* The question a reader actually has is "can I leave this out". Marking the
     optional ones answers it; marking the required ones makes them infer it. */
  const field = read("src/components/ui/field.tsx");
  assert.match(field, /optional\?: boolean/);
  assert.match(field, /\{optional && \(/, "the mark is not rendered");
});

/* ---------------------------------------------------------------------------
   A CONFIGURATION ROUTE RENDERS NO HERO CARD, AND THE EXEMPTION IS A LIST.

   `docs/concepts/design.md` has granted Settings NO FIGURE since the page contract was
   written, and that was quietly implemented as an EMPTY CARD: a bordered box
   most of a phone wide whose entire contents were the word already printed in
   the sidebar and again in the app bar. The card exists so a caveat cannot be
   scrolled away from the figure it qualifies; with no figure there is nothing to
   bind.

   THE SHELL NOW HAS TWO LEGAL SHAPES, WHICH IS WHY THIS GUARD EXISTS. A type
   can say that leading with a title is a legal shape; it cannot say WHICH
   routes may take it, because nothing in the markup distinguishes a route that
   reports nothing from a route whose figure was forgotten — both are a heading
   and no number. So the answer is declared in `lib/page-contract.ts` and this
   asserts the source agrees with it, in both directions: a route that helps
   itself to the shape fails the build, and a route named on the list that does
   not exist, or that leads with a figure after all, fails it too. Without the
   second direction the list would rot into a comment.

   IT FOLLOWS THE VIEW, because a route file comes in two shapes: it renders
   `Page` itself — Settings and Account do — or it imports one view from
   `src/views` and hands it plain props, which is most of them. A guard reading
   only `src/app` would see the first kind and be blind to the second, and a
   guard that sees a fraction of what it claims to guard is the `figure-audit`
   lesson in a new place.
--------------------------------------------------------------------------- */

/**
 * `src/app/(dashboard)/settings/page.tsx` → `/settings`.
 *
 * The three things Next strips: the `src/app` prefix, the `/page.tsx` suffix,
 * and any `(group)` segment — a route group is a layout, never a path. The root
 * page maps to `/` rather than to the empty string it literally reduces to.
 */
function routeOf(file: string): string {
  const route = file
    .replace(/^src\/app/, "")
    .replace(/\/page\.tsx$/, "")
    .replace(/\/\([^/]+\)/g, "");
  return route === "" ? "/" : route;
}

/**
 * Every `<Page …>` opening tag in a source file, with its props' VALUES elided:
 * `<Page hero={} className="x">`.
 *
 * A SCAN AND NOT A REGEX, for the reason `figure-audit` records: a `>` inside a
 * prop's braces — `note={n > 0 ? … : …}` — is not the end of the tag, and taking
 * the first one cuts the element short and reports it as clean. Comments are
 * skipped before quotes are counted, because this codebase comments inside JSX
 * and an apostrophe in one opens a string that never closes; that bug had the
 * scan run on and blame an innocent hero. Duplicated rather than shared: the
 * original is a private helper in another test file, and importing across two
 * guards to save fifteen lines couples them for no gain.
 *
 * ELIDING THE VALUES IS NOT TIDINESS, IT IS THE FIX FOR THIS GUARD'S FIRST
 * FALSE POSITIVE. `notices={<Callout title="…">…</Callout>}` is inside the
 * opening tag, so a search for `title=` over the raw text named five routes that
 * lead with a figure and always have. What this guard asks is which props the
 * PAGE was given, so the values go and only the names at depth zero remain.
 */
function pageTags(src: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf("<Page"); at !== -1; at = src.indexOf("<Page", at + 1)) {
    // `<PageTitle` is a different element. Only `<Page>` and `<Page …` count.
    if (/[A-Za-z]/.test(src[at + 5] ?? "")) continue;
    let depth = 0;
    let quote = "";
    let tag = "";
    for (let i = at; i < src.length; i++) {
      const c = src[i]!;
      if (quote) {
        if (depth === 0) tag += c;
        if (c === quote && src[i - 1] !== "\\") quote = "";
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        const close = src.indexOf("*/", i + 2);
        if (close === -1) break;
        i = close + 1;
        continue;
      }
      if (c === "/" && src[i + 1] === "/") {
        const nl = src.indexOf("\n", i);
        if (nl === -1) break;
        i = nl;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") { quote = c; if (depth === 0) tag += c; continue; }
      if (c === "{") { depth++; if (depth === 1) tag += "{}"; continue; }
      if (c === "}") { depth--; continue; }
      if (depth > 0) continue;
      tag += c;
      if (c === ">") { out.push(tag); break; }
    }
  }
  return out;
}

/** Whether any `Page` in this source is passed a `title` rather than a `hero`. */
const leadsWithTitle = (src: string) => pageTags(src).some((t) => /\btitle=/.test(t));

/**
 * Every route, with the modules that render its page shell.
 *
 * ONE HOP INTO `src/views` AND NO FURTHER, deliberately. A route file either
 * calls `Page` itself — Settings and Transactions do — or imports exactly one
 * view and hands it plain props, which is the seam the render tests already use.
 * Anything deeper would be a component composing the shell for someone else, and
 * the assertion below refuses that outright rather than chasing it, because a
 * page shell whose route cannot be named is a page this guard cannot place.
 */
function routeShells(): { route: string; files: string[] }[] {
  return sources()
    .filter((f) => f.startsWith("src/app/") && f.endsWith("/page.tsx"))
    .map((f) => {
      const views = [...read(f).matchAll(/from "@\/views\/([A-Za-z]+)"/g)]
        .map((m) => `src/views/${m[1]}.tsx`);
      return { route: routeOf(f), files: [f, ...views] };
    });
}

test("the page-title guard can see the routes it claims to guard", () => {
  /* A grep over nothing passes forever. This one has two ways to see nothing —
     no routes, or a tag scanner that matches no `<Page` — so both are asserted,
     and against a named file rather than a count alone. */
  const shells = routeShells();
  assert.ok(shells.length > 10, `only found ${shells.length} routes — the walk is broken`);
  assert.ok(shells.some((r) => r.route === "/settings"), "the settings route was not found");
  assert.equal(pageTags(read("src/app/(dashboard)/settings/(tabs)/page.tsx")).length, 1,
    "the scanner cannot see the Page in the settings route");
  assert.ok(shells.some((r) => r.files.some((f) => pageTags(read(f)).some((t) => /\bhero=/.test(t)))),
    "no route was found leading with a hero, so the scan is reading the wrong files");
});

test("A ROUTE THAT LEADS WITH A PAGE TITLE IS ON THE NAMED LIST", () => {
  const shells = routeShells();
  const titled = shells.filter((r) => r.files.some((f) => leadsWithTitle(read(f))));

  /* NAMED SEPARATELY, because the two ways to be wrong need different fixes and a
     set difference does not say which happened: a route on the list with no page
     file is a list entry to delete or a route to build, and a route rendering a
     title without a line on the list is a page to give a figure. */
  const nonexistent = TITLE_ROUTES.filter((r) => !shells.some((s) => s.route === r));
  assert.deepEqual(nonexistent, [],
    "on the list in src/lib/page-contract.ts and there is no such route: " + nonexistent.join(", "));

  const orphans = sources()
    .filter((f) => !titled.some((r) => r.files.includes(f)) && leadsWithTitle(read(f)))
    .filter((f) => f !== "src/components/ui/page.tsx");
  assert.deepEqual(orphans, [],
    "a page shell leads with a title in a file no route reaches, so the guard cannot "
    + "name the route it belongs to — put the shell in the route file or its view:\n  "
    + orphans.join("\n  "));

  /* MUTATION-CHECKED IN BOTH DIRECTIONS: adding a route to the list that has no
     page file fails the first assertion, and removing `/settings` from the list
     while the route still renders a title fails this one. */
  assert.deepEqual(
    titled.map((r) => r.route).sort(),
    [...TITLE_ROUTES].sort(),
    "the routes that lead with a page title are not the ones named in "
    + "src/lib/page-contract.ts. A route reports a figure and leads with a hero card, "
    + "or it reports nothing and is on the list.",
  );
});

/** Whether any `Page` in this source is passed a `greeting`. */
const greets = (src: string) => pageTags(src).some((t) => /\bgreeting=/.test(t));

test("A ROUTE THAT GREETS ABOVE ITS FIGURE IS ON THE NAMED LIST", () => {
  /* The one thing allowed above a hero card, and only where the owner asked for
     it. Both directions, as for titles: a route that helps itself to a greeting
     fails, and a route named on the list that does not greet fails too. */
  const shells = routeShells();
  const greeting = shells.filter((r) => r.files.some((f) => greets(read(f))));
  assert.deepEqual(greeting.map((r) => r.route).sort(), [...GREETING_ROUTES].sort(),
    "the routes that greet above their figure are not the ones named in GREETING_ROUTES");
  assert.ok(greets('<Page greeting={<Greeting />} hero={<Hero />}>'), "the scanner cannot see a greeting");
});

test("A ROUTE OUTSIDE THE FRAME WITH NO PAGE SHELL IS ON THE NAMED LIST", () => {
  /* Outside `(dashboard)` is legal (the front door, the printout, the Wrapped
     story), and so is a surface with no `Page`; together they are the one place
     a screen can skip the contract without a hero or a title, so who may do it is
     declared. Both directions: a new frameless route fails until it is named with
     its reason, and a named route that grew a shell, or went away, fails too. */
  const outside = routeShells().filter((r) => !r.files[0]!.includes("/(dashboard)/"));
  assert.ok(outside.some((r) => r.route === "/login"), "the walk cannot see the routes outside the frame");
  const bare = outside.filter((r) => !r.files.some((f) => pageTags(read(f)).length > 0));
  assert.deepEqual(bare.map((r) => r.route).sort(), [...FRAMELESS_ROUTES].sort(),
    "the routes outside the frame that render no Page are not the ones named in "
    + "FRAMELESS_ROUTES (src/lib/page-contract.ts). Use the Page shell, or name the route with its reason.");
});

test("…and the route mapping is proved on a literal, not only on the tree", () => {
  /* Proved on strings as well as on the filesystem, so the mapping is still
     asserted on the day somebody moves a route into a new group — and so
     `/account`, which is on the list and not yet built, has its mapping checked
     before the file exists. */
  assert.equal(routeOf("src/app/(dashboard)/settings/page.tsx"), "/settings");
  assert.equal(routeOf("src/app/(dashboard)/account/page.tsx"), "/account");
  assert.equal(routeOf("src/app/(dashboard)/page.tsx"), "/", "the root page is not the empty string");
  assert.equal(routeOf("src/app/(dashboard)/(config)/settings/page.tsx"), "/settings",
    "a second group in the path is still a layout, not a path segment");
  assert.equal(routeOf("src/app/(dashboard)/property/[id]/page.tsx"), "/property/[id]",
    "a dynamic segment is part of the route and must not be dropped");
});

test("…and the page-title guard would fire on a route that helped itself to the shape", () => {
  // Mutation-checked both ways round, like the date and category guards above.
  assert.ok(leadsWithTitle('<Page title={<PageTitle description="…">Settings</PageTitle>}>'));
  assert.ok(!leadsWithTitle('<Page hero={<Hero label="Net worth" value={money(n, c)} />}>'));

  /* THE SCAN STOPS AT THE OPENING TAG, pinned because a `Section` takes a `title`
     too and every route in the app has several. Both halves are real markup: the
     `>` inside the hero's braces is what broke the naive version of this scanner
     in `figure-audit`. */
  assert.ok(!leadsWithTitle(
    '<Page hero={<Hero note={n > 0 ? "up" : "down"} />}>\n  <Section title="Accounts" />\n</Page>'));
  /* AND A NESTED PROP'S OWN `title` IS NOT THE PAGE'S — this guard's first false
     positive, pinned. Five routes that lead with a figure and always have were
     reported as leading with a title, because a `Callout` in `notices` takes a
     title too and sits inside the opening tag. */
  assert.ok(!leadsWithTitle(
    '<Page hero={<Hero label="Net worth" />} notices={<Callout title="Cost basis">…</Callout>}>'));

  /* AND `PageTitle` ON ITS OWN IS NOT THE SHAPE. The shell decides whether a card
     is drawn; a heading passed as `hero` is the arrangement this issue removed,
     and it must not read as compliance with the thing that replaced it. */
  assert.ok(!leadsWithTitle('<Page hero={<PageTitle>Settings</PageTitle>}>'));
});

test("THE TITLE SHAPE DRAWS NO CARD, AND THE PAGE CONTRACT ACCEPTS IT", () => {
  /* THE REAL COMPONENT, because this is the claim the issue is about: the box is
     gone, not empty. If a card is ever put back around the title, this fails here
     — and the route guard above fails too, from the other direction. */
  /* `PageTitle` IS CALLED RATHER THAN CONSTRUCTED, because this file is `.ts` and
     has no JSX, and `createElement` with `children` in the props object is the one
     shape the lint rule refuses. It is a plain function of its props. */
  const titled = render(createElement(Page, {
    title: PageTitle({ description: "Sources, categories and rules.", children: "Settings" }),
  }));

  pageContract(titled, "the title shape");
  assert.match(titled, /data-slot="page-title"/);
  assert.ok(!titled.includes('data-slot="hero-card"'), "the empty card is back");
  assert.ok(!titled.includes('data-slot="page-hero"'), "a titled page rendered a hero");
  assert.equal((titled.match(/<h1[\s>]/g) ?? []).length, 1,
    "removing the card removed the heading a screen reader navigates by");

  // And the shape it replaces still passes, so the figure branch is untouched.
  pageContract(
    render(createElement(Page, { hero: createElement("h1", null, "Net worth") })),
    "the figure shape",
  );
});

test("…and the contract would fire on either shape rendered wrong", () => {
  /* MUTATED AS MARKUP RATHER THAN BY CALLING `Page` WRONG, and that is the point
     rather than a shortcut: no call to `Page` can produce any of these three —
     the props are a discriminated union and the shell owns the order. What this
     pins is the guard itself, so a future refactor of the shell cannot quietly
     make it unfailable, which is the failure mode this repository keeps meeting. */
  /* THE MESSAGE, NOT MERELY A THROW, and that is what the mutation run found. The
     first version asserted only that `pageContract` threw, and deleting either of
     the two new assertions left it green: every one of these mutants trips more
     than one check, so "something failed" cannot tell which check is load-bearing.
     Matching the message pins each assertion to the markup it exists for. */
  const refuses = (html: string, message: RegExp) =>
    assert.throws(
      () => pageContract(html, "mutant"),
      (e: unknown) => e instanceof assert.AssertionError && message.test(e.message),
      `the contract accepted markup it exists to refuse: ${message.source}`,
    );

  refuses(
    '<div data-slot="page"><h1>Settings</h1><div data-slot="page-title">x</div></div>',
    /leads with neither a hero card nor a page title/,
  );
  refuses(
    '<div data-slot="page"><div data-slot="page-title"><h1>Settings</h1></div>'
    + '<div data-slot="hero-card">x</div></div>',
    /leads with a page title and still draws a hero card/,
  );
  refuses(
    '<div data-slot="page"><div data-slot="page-title"><h1>Settings</h1></div>'
    + '<div data-slot="page-hero">x</div></div>',
    /leads with a page title and renders a hero as well/,
  );
  refuses(
    '<div data-slot="page"><div data-slot="hero-card">'
    + '<div data-slot="callout">a caveat</div><div data-slot="page-hero"><h1>Net worth</h1></div>'
    + "</div></div>",
    /renders something above its figure, inside the card/,
  );
  /* #180: the order is hero → notices → stats → sections, and no page has an Assist. */
  refuses(
    '<div data-slot="page"><div data-slot="hero-card">'
    + '<div data-slot="page-hero"><h1>Net worth</h1></div>'
    + '<div data-slot="page-stats">tiles</div><div data-slot="page-notices">a caveat</div>'
    + "</div></div>",
    /the card's parts are out of order/,
  );
  refuses(
    '<div data-slot="page"><div data-slot="hero-card">'
    + '<div data-slot="page-hero"><h1>Net worth</h1></div></div>'
    + '<div data-slot="assist">Ask the model</div></div>',
    /renders an Assist region/,
  );
  /* And the four-tile cap, which read a class the row never had until #180 named the slot. */
  refuses(
    '<div data-slot="page"><div data-slot="hero-card">'
    + '<div data-slot="page-hero"><h1>Net worth</h1></div>'
    + `<div data-slot="page-stats">${"<div>tile</div>".repeat(5)}</div>`
    + "</div></div>",
    /has a stat row of 5/,
  );
});

test("THE SHELL DRAWS HERO, NOTICES AND STATS IN THAT ORDER, AND HAS NO ASSIST SLOT (#180)", () => {
  const html = render(createElement(Page, {
    hero: createElement("h1", null, "Net worth"),
    notices: createElement("p", null, "a caveat"),
    stats: createElement("div", null, "a tile"),
  }));
  pageContract(html, "every slot");
  const at = (slot: string) => html.indexOf(`data-slot="${slot}"`);
  assert.ok(at("page-hero") >= 0 && at("page-hero") < at("page-notices") && at("page-notices") < at("page-stats"),
    "the shell no longer names its notices and stats, or draws them out of order");
  assert.equal(existsSync(join(process.cwd(), "src/components/ui/assist.tsx")), false, "the Assist component is back");
});

/* ---------------------------------------------------------------------------
   EVERY ROUTE A READER CAN REACH HAS A NAME IN THE CHROME.

   A route is named by longest-prefix match over `NAMED_ROUTES`, which the command
   palette lists. Nothing asserted that the list COVERED the routes, so `/account`,
   deliberately kept out of the rail because it is behind the avatar, once had no name
   at all: an empty heading, silently, on the one route that had just moved.

   TWO LISTS AND BOTH DIRECTIONS. `NAV_ITEMS` is what the rail DRAWS and
   `NAMED_ROUTES` is what the chrome can NAME, and the second is deliberately longer.
   A route missing from the second cannot be searched for; a route wrongly added to the
   first grows a second door. So this asserts coverage against the filesystem rather than
   against either list, which is the only source that knows what a reader can
   actually reach.
--------------------------------------------------------------------------- */

test("EVERY ROUTE HAS A NAME THE COMMAND PALETTE CAN OFFER, including the ones with no rail row", () => {
  /* Longest match wins, and `/` is the exception because every path starts with it. */
  const nameOf = (path: string) => [...NAMED_ROUTES]
    .filter((i) => i.href !== "/")
    .sort((a, b) => b.href.length - a.href.length)
    .find((i) => path.startsWith(i.href))?.label
    ?? (path === "/" ? "Overview" : undefined);

  const routes = routeShells()
    /* ONLY THE ROUTES INSIDE THE FRAME. The palette belongs to the `(dashboard)`
       layout; `/privacy` (khipu-private#308) is public and lives outside it. Derived from
       the file's path so a route moved out of the group is excluded by where it is, not
       by a list somebody has to remember. */
    .filter((r) => r.files[0]?.includes("/(dashboard)/"))
    .map((r) => r.route)
    /* A RECORD'S ROUTE IS NAMED BY ITS SECTION, which the prefix match already
       does: `/property/[id]` resolves through `/property`. Substituted rather than
       skipped, so a dynamic route with no section still fails. */
    .map((r) => r.replace(/\[[^\]]+\]/g, "1"));

  assert.ok(routes.length > 10, `only found ${routes.length} routes — the walk is broken`);
  const nameless = routes.filter((r) => !nameOf(r));
  assert.deepEqual(nameless, [],
    `these routes have no name in the chrome; add them to NAMED_ROUTES in lib/navigation.ts: ${nameless.join(", ")}`);
});

test("…and Account and Settings are nameable WITHOUT being rows in the rail", () => {
  /* Both halves, because the fix for a route with no name is one line from
     re-creating the duplication that moved it: docs/concepts/design.md § 4 files account
     surfaces behind one avatar, and the rail had been offering a second door to
     the same thing. */
  const places = placeEntries().map((e) => e.href);
  for (const href of ["/account", "/settings"]) {
    assert.ok(places.includes(href), `the command palette cannot find ${href}`);
    assert.ok(!NAV_ITEMS.some((i) => i.href === href),
      `${href} is back in the rail, which is the second door that moving it removed`);
  }
});
