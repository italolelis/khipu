import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { globSync } from "node:fs";

/* ---------------------------------------------------------------------------
   NO FIGURE IN THIS APP IS A DASH.

   `Stat` and `Hero` grew a withheld state so a tile that cannot compute its
   figure says WHY — which fixed two call sites and left the rest of the app doing
   what it had always done: `value={x !== undefined ? fmt(x) : "—"}`, a dash where
   a number goes and a caption describing the figure that is not there. A reader
   meeting one cannot tell a missing input from a broken app.

   THIS IS THE ENUMERATION, AND IT IS THE POINT OF THE TICKET RATHER THAN A LIST
   IN A COMMIT MESSAGE. A list goes stale the first time somebody adds a tile; a
   test does not. It reads the source rather than the rendered page deliberately:
   the browser sweep in `smoke.spec.ts` can only see the states this database
   produces, and on a database where every figure computes it finds nothing to
   check. Every call site exists whatever the data says.

   AN ARGUMENT FOR KEEPING A DASH IS A LEGITIMATE ANSWER. It just has to be
   written down at the call site, where the next reader is, rather than in a pull
   request nobody re-reads — so the marker below is the whole exemption mechanism:
   one comment, carrying a reason a person wrote.
--------------------------------------------------------------------------- */

/** Every dash a reader could mistake for a figure: em, en, hyphen, minus. */
const DASH = /["'`][—–\-−]["'`]/;

/**
 * How a call site opts out, with its argument attached.
 *
 * Deliberately verbose. A short marker gets typed reflexively; this one has to be
 * meant, and it reads as a claim in the diff that introduces it.
 */
const EXEMPT = "figure-audit: keeps its dash because";

/** The primitives that hold a figure. A dash in one of these is the defect. */
const FIGURE_TAGS = ["<Stat", "<Hero"];

type Site = { file: string; line: number; text: string };

/**
 * How far the JSX element starting at `from` runs, in characters.
 *
 * Brace depth and quotes, and nothing cleverer: enough to know that a `>` inside
 * `{…}` or inside a string is not the end of a tag, which is the only thing the
 * naive version got wrong. Not a JSX parser and does not need to be — it is
 * looking for a dash in the props of an element whose tag it already found.
 */
function elementEnd(src: string, from: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === quote && src[i - 1] !== "\\") quote = null;
      continue;
    }
    /* COMMENTS ARE SKIPPED BEFORE QUOTES ARE COUNTED, and this is not tidiness.
       This codebase comments densely and in prose, so an apostrophe — "the
       PORTFOLIO's delta" — opened a string that never closed, the scan ran on
       past the element, and it inherited the dash from the NEXT tile's props.
       The overview's hero was reported as an offender for a dash three tiles
       below it: a finding pointing at innocent code, which costs more trust than
       a missed one. */
    if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close === -1) return src.length - from;
      i = close + 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      if (nl === -1) return src.length - from;
      i = nl;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0 && c === ">") return i - from + 1;
  }
  return src.length - from;
}

/** Every figure-bearing element in the app, with its own text. */
function figureSites(): Site[] {
  const out: Site[] = [];
  const files = globSync("src/**/*.tsx").filter((f) => !f.includes("__tests__"));
  assert.ok(files.length > 10, `expected the app's components, found ${files.length}`);

  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const tag of FIGURE_TAGS) {
      let at = src.indexOf(tag);
      while (at !== -1) {
        /* THE ELEMENT'S OWN TEXT, and no more: from the tag to the `>` that closes
           it — found by tracking brace depth rather than by `indexOf(">")`.
           THE FIRST VERSION TOOK THE FIRST `>` AND UNDER-REPORTED, which is the
           worst way for an audit to pass. A prop containing a comparison —
           `value={p.instalmentsOutstanding > 0 ? … : "—"}` — supplies a `>` inside
           its own braces, so the element was cut off before its dash and the call
           site read as clean. Taking a fixed number of characters instead has the
           opposite failure: on a dense stat row it reads the NEXT tile's props and
           blames this one. */
        const end = elementEnd(src, at);
        out.push({
          file,
          line: src.slice(0, at).split("\n").length,
          /* The two lines above the element come along, so an exemption can sit
             where a reader would naturally write one: immediately before it. */
          text: src.slice(Math.max(0, src.lastIndexOf("\n", src.lastIndexOf("\n", at - 1) - 1)), at + end),
        });
        at = src.indexOf(tag, at + 1);
      }
    }
  }
  return out;
}

test("THE AUDIT FINDS EVERY FIGURE IN THE APP, or it is auditing nothing", () => {
  /* A scan that silently matched no files would pass every assertion below while
     checking nothing at all — the shape this repo has been bitten by repeatedly.
     So the enumeration asserts its own reach first. */
  const sites = figureSites();
  assert.ok(sites.length > 20, `found only ${sites.length} figures; the scan is broken`);
  assert.ok(
    sites.some((s) => s.file.includes("views/Overview")),
    "the overview has figures and the scan did not see them",
  );
  assert.ok(
    sites.some((s) => s.text.includes("withheld")),
    "no withheld figure found, so the scan cannot tell one from a dash",
  );

  /* THE SCAN HAS TO SEE PAST A COMPARISON OPERATOR, pinned because it did not.
     A `>` inside a prop's braces ended the element early, so a dash after it was
     invisible and the call site read as clean — an audit that under-reports is
     worse than no audit, because it reports the absence of findings. */
  /* AND IT MUST NOT BLEED INTO THE NEXT ELEMENT, pinned because it did that too.
     Prose comments carry apostrophes — "the PORTFOLIO's delta" — which opened a
     string that never closed, so the overview's hero swallowed the tiles below it
     and was reported as an offender for a dash it does not contain. A finding that
     points at innocent code costs more trust than a missed one. */
  /* NET WORTH'S HERO since the overview leads with the health score (whose
     hero is its own component, not a `Hero` call site). Same shape: a prose
     comment above it, tiles with withheld figures below it. */
  const overviewHero = sites.find((s) =>
    s.file.includes("views/NetWorth") && s.text.includes('label="Net worth"'));
  assert.ok(overviewHero, "net worth's hero is the fixture for this and was not found");
  assert.ok(!DASH.test(overviewHero.text),
    "the scan ran past the hero and inherited a dash from a tile below it");

  const withComparison = sites.filter((s) => /value=\{[^}]*[<>]=?\s/.test(s.text));
  assert.ok(withComparison.length > 0,
    "no figure with a comparison in its value expression — the guard below is untested");
  for (const s of withComparison) {
    assert.ok(s.text.includes("}"),
      `${s.file}:${s.line} was cut off before its props closed, so its dash is invisible`);
  }
});

test("NO FIGURE IS A DASH, unless somebody wrote down why", () => {
  /* The rule the withheld state exists to make keepable. A dash in a figure slot
     is a tile saying nothing where it promised a number; the withheld state says
     the same absence WITH a condition attached, and the type refuses to let the
     condition be omitted. */
  const offenders = figureSites()
    .filter((s) => DASH.test(s.text))
    .filter((s) => !s.text.includes(EXEMPT))
    .map((s) => `${s.file}:${s.line}`);

  assert.deepEqual(offenders, [],
    "these figures render a dash with no reason beside it. Either give the tile "
    + `\`withheld="<the condition>"\`, or write \`${EXEMPT} …\` above it:\n  `
    + offenders.join("\n  "));
});
