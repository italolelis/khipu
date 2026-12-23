import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";

// ---------------------------------------------------------------------------
// Source guard: no direct money()/signed()/moneyCompact() call rendered as
// visible text in views/ or components/ (khipu-private#377, the contract step of khipu-private#369).
//
// THE GATE IS ON THE SOURCE, not the rendered output — `privacyContract` and
// the browser sweep together guard the runtime; this guards the source so a
// future call site that cannot reach either runtime check is caught immediately.
// The shape of `design-system.test.ts`, for its reason: it costs a millisecond,
// and the way these regress is a view added in a hurry.
//
// WHAT IS REFUSED: a direct format call whose result is a JSX child — an
// expression {money(x)} or {signed(x)} or {moneyCompact(x)} that becomes a
// text node. Those must go through <Money> so privacy mode can blur them.
//
// WHAT IS ALLOWED:
//
// 1. CHARTS — `src/components/charts/`: string-only formatters use chart privacy,
//    and sr-only lists retain the actual figures. The directory is excluded
//    from this JSX guard; the browser sweep reads SVG and tooltips themselves.
//
// 2. IMPLEMENTATIONS — `money.tsx` and `amount-echo.tsx` are the primitives
//    and may import and call the format functions directly.
//
// 3. STRUCTURAL EXEMPTIONS, checked by the TypeScript AST so they cannot
//    silently over-reach:
//
//    a. `aria-label={money(...)}` — read by the user's own assistive
//       technology, not visible on a shared screen (khipu-private#369, story 18).
//
//    b. `format={(n) => money(n, c)}` and the other chart format props
//       (tickFormatter, valueFormatter, labelFormatter) — the arrow function's
//       result is a string the chart library renders in its own SVG, never a
//       DOM text node owned by this code.
//
//    c. `<p className="sr-only">{money(x)}</p>` — not painted on a shared
//       screen; the browser sweep skips .sr-only elements. The check walks the
//       JSX ancestor chain rather than looking at lines around the call, so a
//       string containing "sr-only" cannot spoof it.
//
// 4. NAMED CALL-SITE LIST — every remaining legitimate site, named here by
//    file path and the enclosing JSX attribute / object property / variable,
//    with its reason. This list replaces the word-on-a-line patterns that the
//    previous version used (blurred, meta:, label:`, => money(), sr-only in the
//    preceding two lines). Those patterns were too broad: `=> money(` exempted
//    DataTable `render` arrows, `meta:` and `blurred` matched anywhere in the
//    line, and the two-line sr-only window was defeated by a string containing
//    the word.
//
// THE GUARD ASSERTS ITS OWN REACH FIRST. A guard over a directory it cannot
// see passes forever; `design-system.test.ts` learned this.
//
// MUTATION-TESTED (see the fixture test below): the scanner is run on small
// inline sources and the result is checked, so a change that breaks the scanner
// cannot hide behind a green "no offenders" on the codebase.
// ---------------------------------------------------------------------------

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory() && e.name !== "__tests__") walk(p, out);
    else if (e.name.endsWith(".tsx") && !e.name.includes(".test.")) out.push(p);
  }
  return out;
}

/** Files that implement the amount primitive itself — they may call the formatters. */
const IMPL = new Set([
  "src/components/ui/money.tsx",
  "src/components/ui/amount-echo.tsx",
]);

/** Chart components: axes, tooltips and sr-only lists are out of scope (khipu-private#369). */
const CHARTS_DIR = "src/components/charts/";

/** The format-function names the guard polices. */
const CALL = /\b(money|signed|moneyCompact)\(/;

/**
 * JSX attribute names whose values are strings rendered by a chart library in
 * its own SVG — never a DOM text node owned by this code.
 *
 * DIRECT ARROW ONLY: the arrow function must be the VALUE of the JSX attribute,
 * not any arrow elsewhere in the file. `render: (r) => money(...)` in a
 * DataTable cell is NOT a chart format callback and must not be exempted here.
 */
const CHART_FORMAT_PROPS = new Set([
  "format", "tickFormatter", "valueFormatter", "labelFormatter",
]);

// ---------------------------------------------------------------------------
// AST-based scanner
// ---------------------------------------------------------------------------

/**
 * Find the nearest enclosing named context for a node.
 *
 * "Named" means a JSX attribute, an object property assignment, a variable
 * declaration, or — as a fallback — a JSX element opening tag. The first match
 * wins, walking up the ancestor chain.
 */
function enclosingName(node: ts.Node): string | null {
  let n = node.parent;
  while (n) {
    if (ts.isJsxAttribute(n)) {
      const name = n.name;
      if (ts.isIdentifier(name)) return name.text;
    }
    if (ts.isPropertyAssignment(n)) {
      const name = n.name;
      if (ts.isIdentifier(name)) return name.text;
    }
    if (ts.isVariableDeclaration(n)) {
      const name = n.name;
      if (ts.isIdentifier(name)) return name.text;
    }
    /* JSX element as final fallback: a call that is a child of an element and
       cannot be identified by an ancestor attribute or property. For content
       children, the ancestor is the full JsxElement; for self-closing it is
       the JsxSelfClosingElement directly. */
    if (ts.isJsxElement(n)) {
      const tag = n.openingElement.tagName;
      if (ts.isIdentifier(tag)) return tag.text;
    }
    if (ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName;
      if (ts.isIdentifier(tag)) return tag.text;
    }
    n = n.parent;
  }
  return null;
}

/** True when the call is the value (possibly nested) of an `aria-label` attribute. */
function isInsideAriaLabel(node: ts.Node): boolean {
  let n = node.parent;
  while (n) {
    if (ts.isJsxAttribute(n)) {
      const name = n.name;
      return ts.isIdentifier(name) && name.text === "aria-label";
    }
    /* Stop at any other JSX construct — the aria-label can only be a direct
       attribute of one element, and crossing element boundaries means we are
       in a child context, not an attribute. */
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) return false;
    n = n.parent;
  }
  return false;
}

/**
 * True when the call is inside a JSX element whose className contains sr-only.
 *
 * WALKS THE ANCESTOR JSX ELEMENTS, not just the two lines before the call.
 * A string containing "sr-only" in production code cannot spoof this.
 */
function isInsideSrOnly(node: ts.Node): boolean {
  let n = node.parent;
  while (n) {
    /* JSX content nodes have this ancestor chain:
       call → JsxExpression → JsxElement → JsxOpeningElement (first child)
       We check the full JsxElement by reading its openingElement. */
    const openingEl =
      ts.isJsxElement(n) ? n.openingElement :
      ts.isJsxSelfClosingElement(n) ? n : null;
    if (openingEl) {
      for (const attr of openingEl.attributes.properties) {
        if (!ts.isJsxAttribute(attr)) continue;
        if (!ts.isIdentifier(attr.name) || attr.name.text !== "className") continue;
        const val = attr.initializer;
        if (!val) continue;
        const className =
          ts.isStringLiteral(val) ? val.text :
          ts.isJsxExpression(val) && val.expression && ts.isStringLiteral(val.expression)
            ? val.expression.text : "";
        if (/\bsr-only\b/.test(className)) return true;
      }
    }
    n = n.parent;
  }
  return false;
}

/**
 * True when the call is the return value of an arrow function that is the
 * direct value of a chart format JSX attribute.
 *
 * Pattern: `CallExpression` → `ArrowFunction` → `JsxExpression` → `JsxAttribute`
 * where the attribute name is in CHART_FORMAT_PROPS.
 *
 * NOT EXEMPT: an arrow function nested further, like a DataTable render callback
 * — `render: (r) => money(...)`. Those are JSX children via a DataTable prop,
 * not direct chart format callbacks.
 */
function isInsideChartFormatProp(node: ts.Node): boolean {
  /* Walk up: once we cross a function boundary that is not the IMMEDIATE parent
     (i.e., ArrowFunction whose child is the call or its containing expression),
     stop. This keeps the check precise to direct format callbacks. */
  let n = node.parent;
  while (n) {
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const expr = n.parent;
      if (!ts.isJsxExpression(expr)) return false;
      const attr = expr.parent;
      if (!ts.isJsxAttribute(attr)) return false;
      const name = attr.name;
      return ts.isIdentifier(name) && CHART_FORMAT_PROPS.has(name.text);
    }
    /* Cross-function boundaries stop the search immediately. */
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) return false;
    n = n.parent;
  }
  return false;
}

/**
 * Run the AST-based scanner on `source` and return any offending call sites.
 *
 * Returns `"${file}:${line}  ${snippet}"` for each call that is not exempted
 * by the structural checks and is not in the named list.
 *
 * Exported for the fixture tests below.
 */
export function scan(
  source: string,
  filePath: string,
  namedList: Set<string>, // "file::enclosing" pairs
): string[] {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const offenders: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && /^(money|signed|moneyCompact)$/.test(callee.text)) {
        // Structural exemptions — these cannot over-reach because they check the AST.
        if (isInsideAriaLabel(node)) { ts.forEachChild(node, visit); return; }
        if (isInsideChartFormatProp(node)) { ts.forEachChild(node, visit); return; }
        if (isInsideSrOnly(node)) { ts.forEachChild(node, visit); return; }

        // Named call-site list.
        const enc = enclosingName(node);
        if (enc !== null && namedList.has(`${filePath}::${enc}`)) {
          ts.forEachChild(node, visit); return;
        }

        const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
        const snippet = node.getText(sf).slice(0, 60);
        offenders.push(`${filePath}:${line + 1}  ${snippet}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return offenders;
}

// ---------------------------------------------------------------------------
// Named call-site list
//
// Every remaining legitimate site: file + enclosing named entity, with reason.
// The test below verifies that every entry in this list matches at least one
// actual call in the codebase — a dead entry fails the build.
//
// ORDERED BY FILE, for readability.
// ---------------------------------------------------------------------------

type ExemptSite = {
  file: string;
  /**
   * The nearest JSX attribute, object property, or variable declaration that
   * contains the call, as returned by `enclosingName()`.
   */
  enclosing: string;
  reason: string;
};

const NAMED_CALL_SITES: ExemptSite[] = [
  {
    file: "src/views/Cashflow.tsx",
    enclosing: "meta",
    // The `meta` field in RankedBars' and Sankey's row config is an HTML tooltip
    // string rendered by the chart on hover. It is not a DOM text node Khipu owns.
    // A follow-up (#30) will address chart tooltips; it is out of scope for khipu-private#369.
    reason: "chart HTML tooltip — out of scope, see #30",
  },
  {
    file: "src/views/NetWorth.tsx",
    enclosing: "meta",
    reason: "chart HTML tooltip — out of scope, see #30",
  },
  {
    file: "src/components/equity/CurveBars.tsx",
    enclosing: "title",
    // `title` is an SVG attribute on a chart `<rect>`. It is a string; it cannot
    // hold a React element. The blurred gate drops the amount with privacy on;
    // the browser sweep's `[title]` check covers any that slip through.
    reason: "SVG chart element title — string-only; blurred gate required; [title] covered by rendered check",
  },
  {
    file: "src/components/equity/LiquidationDialog.tsx",
    enclosing: "hint",
    // `Field.hint` is typed `string`. Widening it to `ReactNode` is tracked but
    // out of scope for khipu-private#369; the blurred gate replaces the amount with words.
    reason: "Field.hint is typed string; cannot hold ReactNode; blurred gate required",
  },
  {
    file: "src/components/equity/LiquidationDialog.tsx",
    enclosing: "option",
    // `<option>` cannot hold a React element, so <WithAmounts> cannot be used.
    // The blurred gate drops the amount entirely with privacy on (khipu-private#369, story 20).
    reason: "option element — cannot hold ReactNode; amount dropped under privacy",
  },
  {
    file: "src/components/planning/CommittedAhead.tsx",
    enclosing: "title",
    reason: "SVG chart element title — string-only; blurred gate required; [title] covered by rendered check",
  },
  {
    file: "src/components/portfolio/Dividends.tsx",
    enclosing: "title",
    reason: "SVG chart element title — string-only; blurred gate required; [title] covered by rendered check",
  },
  {
    file: "src/components/portfolio/LiveCoins.tsx",
    enclosing: "fmtY",
    // `fmtY` is a local variable holding a chart axis format callback. Its result
    // is a string the chart renders in its own SVG. The assignment is not in a JSX
    // attribute (so the structural check does not reach it), but its only consumer
    // is the chart's `format` prop.
    reason: "chart axis format callback assigned to local variable — renders in chart SVG",
  },
  {
    file: "src/components/portfolio/LiveCoins.tsx",
    enclosing: "label",
    // `label` is a string in the marker/reference-line object passed to TimeSeries.
    // The chart renders it inside its SVG, not as a DOM text node.
    reason: "chart marker label — string in TimeSeries marker object, rendered in SVG",
  },
  {
    file: "src/components/portfolio/Today.tsx",
    enclosing: "label",
    reason: "chart marker label — string in TimeSeries marker object, rendered in SVG",
  },
];

/** Build the lookup set once, for fast per-call checks in `scan`. */
const NAMED_SET: Set<string> = new Set(NAMED_CALL_SITES.map((s) => `${s.file}::${s.enclosing}`));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("the guard can see the files it claims to guard", () => {
  const files = [...walk("src/views"), ...walk("src/components")];
  assert.ok(files.length > 60,
    `only found ${files.length} files — the directory walk is broken`);
  assert.ok(files.includes("src/views/Cashflow.tsx"),
    "src/views/Cashflow.tsx is not in the scan");
  assert.ok(files.includes("src/views/NetWorth.tsx"),
    "src/views/NetWorth.tsx is not in the scan");
  assert.ok(files.includes("src/components/equity/LiquidationDialog.tsx"),
    "src/components/equity/LiquidationDialog.tsx is not in the scan");
  assert.ok(files.includes("src/components/portfolio/Today.tsx"),
    "src/components/portfolio/Today.tsx is not in the scan");
  assert.ok(files.some((f) => f.startsWith(CHARTS_DIR)),
    "no chart file found — the exclusion would be a no-op");
});

/**
 * The scanner is mutation-tested on small fixture sources so a bug in its
 * logic shows up as a failed assertion here, not as a silent "no offenders"
 * on the codebase.
 *
 * EACH FIXTURE IS MINIMAL — just enough JSX to exercise one code path. The
 * named list is empty for all of them (fixtures are not production files).
 */
test("scanner REFUSES a bare JSX amount", () => {
  const src = `export function X() { return <p>{money(x, currency)}</p>; }`;
  assert.deepEqual(scan(src, "src/views/X.tsx", new Set()),
    ["src/views/X.tsx:1  money(x, currency)"],
    "bare JSX money() was not refused");
});

test("scanner REFUSES a DataTable render-arrow — it is NOT a chart format callback", () => {
  /* `render: (r) => money(r.amount, r.currency)` is a DataTable cell renderer:
     it produces a DOM text node, not SVG. The chart-format-prop exemption only
     fires when the arrow is the DIRECT value of format=/tickFormatter=/etc.,
     and this arrow is instead the value of an object property `render`. */
  const src = `export function T() {
    return <DataTable columns={[{ render: (r) => money(r.amount, r.currency) }]} />;
  }`;
  const found = scan(src, "src/views/T.tsx", new Set());
  assert.ok(found.length > 0,
    "DataTable render-arrow was incorrectly exempted as a chart format callback");
});

test("scanner ALLOWS a chart format prop arrow", () => {
  const src = `export function C({ currency }: { currency: string }) {
    return <TimeSeries format={(n) => money(n, currency)} />;
  }`;
  assert.deepEqual(scan(src, "src/components/charts/C.tsx", new Set()), [],
    "chart format-prop arrow was refused");
});

test("scanner ALLOWS aria-label", () => {
  const src = `export function X({ n, c }: { n: number; c: string }) {
    return <span aria-label={money(n, c)}>…</span>;
  }`;
  assert.deepEqual(scan(src, "src/views/X.tsx", new Set()), [],
    "aria-label use was refused");
});

test("scanner ALLOWS sr-only element", () => {
  const src = `export function X({ n, c }: { n: number; c: string }) {
    return <p className="sr-only">From {money(n, c)} to now.</p>;
  }`;
  assert.deepEqual(scan(src, "src/views/X.tsx", new Set()), [],
    "sr-only element was refused");
});

test("scanner is NOT fooled by /* inside a string", () => {
  /* A string containing "/*" should not trigger block-comment mode. The line
     scanner did because it tracked `line.includes("/*")` without checking
     whether that "/*" was inside a string literal. The AST-based scanner
     never enters comment mode: comments are not code nodes. */
  const src = `const pattern = /\\bformat[=({]\\//; // regex contains /*
export function X() { return <p>{money(x, currency)}</p>; }`;
  const found = scan(src, "src/views/X.tsx", new Set());
  assert.ok(found.length > 0,
    "money() after a line with /* inside a regex was incorrectly skipped");
});

test("named list has no dead entries", () => {
  /* Every entry in NAMED_CALL_SITES must match at least one call in the file it
     names. A dead entry means the code was refactored and the reason was not
     cleaned up — it makes the guard harder to maintain and read. */
  for (const site of NAMED_CALL_SITES) {
    const src = readFileSync(join(ROOT, site.file), "utf8");
    // Quick pre-check: does the file even contain the pattern?
    assert.ok(CALL.test(src),
      `NAMED_CALL_SITES entry for ${site.file}::${site.enclosing} — ` +
      "the file contains no money/signed/moneyCompact call at all");
    // Run the scanner with an empty named-set so the target call is reported.
    const withoutThisEntry = new Set(
      NAMED_CALL_SITES
        .filter((s) => !(s.file === site.file && s.enclosing === site.enclosing))
        .map((s) => `${s.file}::${s.enclosing}`),
    );
    const hits = scan(src, site.file, withoutThisEntry);
    assert.ok(
      hits.some((h) => h.startsWith(site.file)),
      `NAMED_CALL_SITES entry ${site.file}::${site.enclosing} has no matching ` +
      "call in the file — remove it or update the enclosing name",
    );
  }
});

test("no direct money()/signed()/moneyCompact() call renders visible text in views/ or components/", () => {
  const files = [...walk("src/views"), ...walk("src/components")]
    .filter((f) => !IMPL.has(f) && !f.startsWith(CHARTS_DIR));

  const offenders: string[] = [];
  for (const path of files) {
    const src = readFileSync(join(ROOT, path), "utf8");
    if (!CALL.test(src)) continue; // fast path: no call at all in this file
    offenders.push(...scan(src, path, NAMED_SET));
  }

  assert.deepEqual(offenders, [],
    "direct format calls outside <Money> — wrap in <Money n={…} currency={…} /> " +
    "or add an entry to NAMED_CALL_SITES with a reason:\n  " +
    offenders.join("\n  "));
});

// ---------------------------------------------------------------------------
// EVERY VIEW RUNS THE RENDERED CHECK, or is named here as rendering no amount.
//
// The source guard above sees a call shape; `privacyContract` sees the markup,
// which is the check that counts (khipu-private#369: greps left survivors three times). A
// view whose test never calls it is a view nothing reads with privacy on, and
// a new screen would start out that way unnoticed. The check REFUSES a fixture
// with no amount in it, because such a fixture proves nothing, so a view that
// cannot show an amount cannot call it either. Those views are listed by name
// with a reason, and the listing is held to the claim: none of them may write
// an amount.
// ---------------------------------------------------------------------------

const NO_AMOUNTS: Record<string, string> = {
  CheckInbox: "the sign-in link was sent; nothing about anyone's money yet",
  FirstRun: "asks for a currency and a country, and has no figures to show",
  NoData: "the empty state, which shows no total on purpose (€0 would read as 'we looked')",
  Privacy: "the privacy notice, outside the frame, prose about data",
  ProviderSignIn: "the OIDC sign-in button, before sign-in; there is no household to show",
  SignIn: "before sign-in, there is no household to show",
  Sources: "every account, its Route and its newest day (#103): the balance column left for Net worth, and `sources.test.tsx` asserts no amount is drawn",
  Stub: "an unbuilt route, which leads with a record count and not a sum",
  TaxDocuments: "a Tax year's documents checklist: names, reasons and the reader's notes, no figure",
  TaxYear: "a Tax year's Overview: its forms and how many lines of each are entered, never a figure (ADR-0036)",
  TaxYears: "the list of Tax years: a year, its state and a count of lines entered, never a sum (ADR-0036)",
  /* --- #160 --- */
  WrappedShare: "a Wrapped year's share image, drawn from the allow-listed rates, count and top Category only: no amount can reach it (`lib/wrapped/__tests__/share.test.ts`)",
  /* --- end #160 --- */
};

test("EVERY VIEW RUNS privacyContract, or is named as rendering no amount", () => {
  const views = readdirSync(join(ROOT, "src/views"))
    .filter((f) => f.endsWith(".tsx")).map((f) => f.replace(/\.tsx$/, ""));
  assert.ok(views.length > 15, `only ${views.length} views found — the walk is broken`);

  const tests = readdirSync(join(ROOT, "src/views/__tests__"))
    .filter((f) => f.endsWith(".test.tsx"))
    .map((f) => readFileSync(join(ROOT, "src/views/__tests__", f), "utf8"));

  const imports = (src: string, v: string) => new RegExp(`["']@/views/${v}["']`).test(src);
  // A view drawn INSIDE a checked view is checked with it: Retirement is Goals'
  // reading, and its test reaches it through Goals. Followed to a fixed point.
  const checked = new Set(views.filter((v) =>
    tests.some((src) => imports(src, v) && /\bprivacyContract\(/.test(src))));
  for (let grew = true; grew;) {
    grew = false;
    for (const v of views) {
      if (checked.has(v)) continue;
      if ([...checked].some((c) => imports(readFileSync(join(ROOT, `src/views/${c}.tsx`), "utf8"), v))) {
        checked.add(v);
        grew = true;
      }
    }
  }
  const unchecked = views.filter((v) => !(v in NO_AMOUNTS) && !checked.has(v));
  assert.deepEqual(unchecked, [],
    "views no test reads with privacy on — call privacyContract with a populated " +
    "fixture, or name the view in NO_AMOUNTS with its reason");

  for (const v of Object.keys(NO_AMOUNTS)) {
    assert.ok(views.includes(v), `NO_AMOUNTS names ${v}, which is no view`);
    const src = readFileSync(join(ROOT, `src/views/${v}.tsx`), "utf8");
    assert.ok(!CALL.test(src) && !/<Money\b|<WithAmounts\b/.test(src),
      `${v} is listed as rendering no amount, and writes one`);
  }
});
