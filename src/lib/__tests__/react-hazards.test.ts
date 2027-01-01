import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/* ---------------------------------------------------------------------------
   Source rules that a running test cannot check.

   THIS FILE EXISTS BECAUSE A RUNTIME GUARD FAILED TO CATCH THE WORST BUG IN THE
   APP. The job poller armed its next timer from inside a `setJobs` updater;
   React StrictMode invokes updaters twice to surface impurity, so every tick
   armed two timers and each of those armed two more. 2ⁿ. One session reached
   3,254 requests with the dev server compiling without pause.

   A Playwright test was written to catch it, the bug was deliberately
   reintroduced, and the test PASSED — because the browser suite runs against a
   production build and StrictMode's double-invocation is development-only. The
   symptom is unreachable from where the tests run; only the cause is visible,
   and the cause is in the source.

   So these are grep-shaped assertions over the source tree. Crude, and they
   catch a whole class of defect in 20ms with no browser, no build and no
   dependence on which mode the app is running in.
--------------------------------------------------------------------------- */

const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== "__tests__") sourceFiles(path, out);
    } else if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

/** The body of a call, from its opening paren to the balanced closing one. */
function callBody(text: string, openParen: number): string {
  let depth = 0;
  for (let i = openParen; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") { depth--; if (depth === 0) return text.slice(openParen, i); }
  }
  return text.slice(openParen);
}

test("NO TIMER IS EVER ARMED INSIDE A STATE UPDATER", () => {
  /* `setThing(prev => { setTimeout(...) })`.
   *
   * An updater must be pure. React calls it twice in development on purpose, so
   * any side effect inside one happens twice — and a self-rescheduling timer
   * that happens twice per tick is exponential, not merely doubled. It works
   * perfectly in production, which is what makes it so hard to find.
   *
   * The honest fix is always the same: compute the value, then act on it
   * outside the updater. */
  const offenders: string[] = [];

  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    // `setX(` where X is capitalised — the React setter convention — followed by
    // something that looks like a callback rather than a plain value.
    const updater = /\bset[A-Z][A-Za-z0-9]*\s*\(\s*(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/g;
    let m: RegExpExecArray | null;
    while ((m = updater.exec(text))) {
      const open = text.indexOf("(", m.index + m[0].indexOf("(") - 1);
      const body = callBody(text, open);
      if (/\bset(Timeout|Interval)\s*\(/.test(body)) {
        offenders.push(`${file.replace(SRC, "src")}: ${m[0].trim()}…`);
      }
    }
  }

  assert.deepEqual(offenders, [],
    `a timer is armed inside a state updater, which React runs twice in development:\n${offenders.join("\n")}`);
});

/**
 * Every `useEffect` whose returned cleanup assigns `X.current = ...` while the effect
 * body never assigns `X.current`. Read from the syntax tree, so it sees
 * `() => () => ...` and `() => { return () => ... }` alike, across lines, which the
 * one-line regex it replaces could not.
 */
export function cleanupOnlyEffects(source: string, fileName = "x.tsx"): number[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const refAssignments = (node: ts.Node, skip?: ts.Node): Set<string> => {
    const out = new Set<string>();
    const walk = (n: ts.Node) => {
      if (n === skip) return;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isPropertyAccessExpression(n.left) && n.left.name.text === "current") {
        out.add(n.left.expression.getText(sf));
      }
      ts.forEachChild(n, walk);
    };
    walk(node);
    return out;
  };
  const isFn = (n: ts.Node | undefined): n is ts.ArrowFunction | ts.FunctionExpression =>
    !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
  /** The function an effect returns: its expression body, or a top-level `return`. */
  const returned = (effect: ts.ArrowFunction | ts.FunctionExpression): ts.Node[] => {
    if (!ts.isBlock(effect.body)) return [effect.body];
    const found: ts.Node[] = [];
    const walk = (n: ts.Node) => {
      if (isFn(n) || ts.isFunctionDeclaration(n)) return; // a nested function's return is not the effect's
      if (ts.isReturnStatement(n) && n.expression) found.push(n.expression);
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(effect.body, walk);
    return found;
  };
  const lines: number[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && /^(useEffect|useLayoutEffect)$/.test(
      ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.getText(sf))) {
      const effect = n.arguments[0];
      if (isFn(effect)) {
        for (const r of returned(effect)) {
          const cleanup = ts.isParenthesizedExpression(r) ? r.expression : r;
          if (!isFn(cleanup)) continue;
          const body = refAssignments(effect, cleanup);
          const bad = [...refAssignments(cleanup)].filter((x) => !body.has(x));
          if (bad.length > 0) lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return lines;
}

test("NO EFFECT IS ONLY A CLEANUP — what the cleanup sets, the mount must reset", () => {
  /* `useEffect(() => () => { gone.current = true; }, [])`.
   *
   * StrictMode mounts, unmounts and mounts again in development. A cleanup that
   * flips a ref with no body to flip it back leaves the SECOND mount believing it
   * has already gone: Suggest goals checked `gone.current` after every poll, saw
   * `true`, returned without clearing its spinner, and span for minutes over a
   * job that had finished in three seconds. Production mounts once, so CI's
   * production build passed it.
   *
   * The fix is a body that sets the flag on mount and a cleanup that unsets it.
   * Read with the TypeScript compiler rather than a regex: the first version was a
   * single-line pattern and missed `() => { return () => ... }` and any effect
   * written across lines. */
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    for (const line of cleanupOnlyEffects(readFileSync(file, "utf8"), file)) {
      offenders.push(`${file.replace(SRC, "src")}:${line}`);
    }
  }
  assert.deepEqual(offenders, [],
    `an effect with only a cleanup breaks under StrictMode's second mount:\n${offenders.join("\n")}`);
});

test("the cleanup rule sees the old SuggestGoals shape in both spellings, and passes the fix", () => {
  const arrow = `useEffect(() => () => { gone.current = true; }, []);`;
  const block = `useEffect(() => {\n  return () => {\n    gone.current = true;\n  };\n}, []);`;
  const fixed = `useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);`;
  const unrelated = `useEffect(() => { const t = setTimeout(f, 1); return () => clearTimeout(t); }, []);`;
  assert.deepEqual(cleanupOnlyEffects(arrow), [1]);
  assert.deepEqual(cleanupOnlyEffects(block), [1]);
  assert.deepEqual(cleanupOnlyEffects(fixed), []);
  assert.deepEqual(cleanupOnlyEffects(unrelated), []);
});

test("a client-side poll is a route handler, never a server action", () => {
  /* A server action's response ALWAYS carries the re-rendered RSC payload of
     the page that called it. Polling one therefore re-renders the entire
     dashboard on every tick — measured at 95.9 kB and ~1s per poll, every 1.5
     seconds during a sync. A route handler returns what it returns.

     Detected structurally: a repeating timer in the same file as an import from
     an `actions` module is the shape of that mistake. */
  const offenders: string[] = [];

  for (const file of sourceFiles(join(SRC, "components")).concat(sourceFiles(join(SRC, "views")))) {
    const text = readFileSync(file, "utf8");
    const reschedules = /setTimeout\s*\(\s*tick|setInterval\s*\(/.test(text);
    if (!reschedules) continue;
    // Which action functions does it import?
    const imports = [...text.matchAll(/import\s*\{([^}]+)\}\s*from\s*"@\/app\/[^"]*actions"/g)]
      .flatMap((m) => m[1]!.split(",").map((s) => s.trim().split(/\s+as\s+/)[0]!.trim()));
    for (const name of imports) {
      // A mutation invoked from a click is fine; the hazard is one on the timer
      // path, and those read rather than write.
      if (/^(get|list|load|read|fetch|recent|poll)/.test(name)) {
        offenders.push(`${file.replace(SRC, "src")}: polls \`${name}\`, a server action`);
      }
    }
  }

  assert.deepEqual(offenders, [],
    `a poll is going through a server action, which re-renders the whole page each tick:\n${offenders.join("\n")}`);
});

/* ---------------------------------------------------------------------------
   AND ONE RULE THAT IS ABOUT COLOUR RATHER THAN REACT, here for the same reason
   everything else in this file is: it is a fact about the SOURCE that no running
   test can see.

   docs/concepts/design.md § Typography and colour: "Colour is chosen in one place." `tone.ts`
   maps `pos | neg | warn | default` to CSS variables and no component picks a
   literal. A component that hardcodes `#e34948` renders correctly, screenshots
   correctly, and is wrong in exactly one way — it does not re-step for the dark
   theme, which is separately stepped rather than an automatic inversion. So the
   failure is invisible in the light theme and subtle in the dark one.

   FOUND BY WRITING THE RULE DOWN AND THEN LOOKING. `hero.tsx` had
   `good ? "text-[var(--pos)]" : "text-destructive"` — two different ways of naming
   a colour in one ternary, and the second is not the loss colour the rest of the
   app uses for a loss.
--------------------------------------------------------------------------- */

test("NO COMPONENT PICKS A COLOUR LITERAL — colour is chosen in `tone.ts`", () => {
  /* Hex and rgb() in a className or a style. `globals.css` is where the literals
     live and is not a component; `tone.ts` is the one module allowed to name a
     variable, and reading `var(--…)` elsewhere is a lesser sin this does not chase
     — the rule being guarded is a LITERAL, which cannot re-step per theme at all. */
  const LITERAL = /(#[0-9a-fA-F]{3,8}\b|\brgba?\()/;
  const offenders: string[] = [];

  for (const file of sourceFiles(join(SRC, "components")).concat(sourceFiles(join(SRC, "views")))) {
    if (file.endsWith("tone.ts")) continue;
    /* VENDORED, AND ITS LITERALS ARE NOT COLOURS ANYONE SEES. EvilCharts'
       `#fff` is the opaque half of a CSS mask, where only alpha is read, and
       its `#ccc` is a SELECTOR matching Recharts' default grid stroke so it can
       be restyled with this app's tokens. Every colour a chart paints arrives
       through its `ChartConfig` as a `var(--chart-*)`, which is what this rule
       protects. Exempted as a folder so an edit there is a deliberate one;
       `src/components/evilcharts/README.md` records what was changed. */
    if (file.includes(`${join("components", "evilcharts")}`)) continue;
    /* COMMENTS DISCUSS COLOURS CONSTANTLY — this file's own header quotes two hex
       values — so the comment is stripped and the code is what is judged.

       STRIPPED ACROSS LINES, WHICH IT WAS NOT. The strip ran per line, so it
       only ever removed a `//` or a block comment that opened and closed on one
       — and this codebase's house style is a multi-line block comment at the
       top of every non-trivial file. `khipu-private#188` in one of those is an issue number
       and matched the hex pattern, so the rule as written forbade a component
       from citing the ticket it was changed by. Newlines are preserved in the
       replacement so the line number in the failure still points at the code.

       AND NO `className` FILTER, which the first version had and which is why it
       proved nothing: a literal planted in `hero.tsx` did not fail it, because the
       offending line sat inside a multi-line `cn(...)` and carried none of the
       words the filter was looking for. A hex literal in a component is wrong
       wherever it appears; there is nothing to narrow to. */
    const text = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "));
    for (const [i, line] of text.split("\n").entries()) {
      const code = line.replace(/\/\/.*$/, "");
      if (LITERAL.test(code)) offenders.push(`${file.replace(SRC, "src")}:${i + 1}: ${code.trim().slice(0, 90)}`);
    }
  }

  assert.deepEqual(offenders, [],
    "a component names a colour instead of asking `tone.ts` for one, so it cannot "
    + `re-step for the dark theme:\n${offenders.join("\n")}`);
});

test("NOTHING THAT CHANGES BY ITSELF SITS ABOVE THE PAGE in the frame", () => {
  /* A page streams in after its frame. A context that changes above it before it has
   * hydrated makes React discard the server's copy and render the page again in the browser,
   * with no error and nothing to see: the jobs poll and the theme hook did it to one load in
   * five while they wrapped `children`. The browser suite met it as a locator finding two of
   * everything, now and then, which reads as a flake.
   *
   * So the page's ancestors are a list, and `Frame` runs no hook that sets state on its own. */
  const sf = ts.createSourceFile("frame.tsx",
    readFileSync(join(SRC, "components/chrome/frame.tsx"), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const frame = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "Frame");
  assert.ok(frame, "no `Frame` in frame.tsx, so this reads nothing");

  const above: string[][] = [];
  const hooks = new Set<string>();
  const visit = (n: ts.Node, tags: string[]) => {
    if (ts.isCallExpression(n) && /^use[A-Z]/.test(n.expression.getText(sf))) hooks.add(n.expression.getText(sf));
    if (ts.isJsxExpression(n) && n.expression?.getText(sf) === "children") above.push(tags);
    const next = ts.isJsxElement(n) ? [...tags, n.openingElement.tagName.getText(sf)] : tags;
    ts.forEachChild(n, (c) => visit(c, next));
  };
  visit(frame, []);

  assert.deepEqual(above, [["CommandPalette", "PrivacyProvider", "FrameInfoContext.Provider", "div"]],
    "something new wraps the page: if it changes without a click, it belongs in `ChromeState`");
  assert.deepEqual([...hooks].sort(), ["useMemo", "useRefresh", "useState"],
    "a hook in `Frame` that sets state after mount re-renders every context above the page");
});
